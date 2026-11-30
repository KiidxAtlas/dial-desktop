//! Video and audio attachments, prepared once when the user sends them: evenly spaced frames the
//! model sees with the prompt, and a timestamped transcript it can read. Sending a file with
//! "Include frames and transcript" on is the approval; nothing here asks the model or the network.
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

/// Frames taken from one video, and from all videos in one prompt.
pub(crate) const FRAMES_PER_VIDEO: usize = 6;
pub(crate) const MAX_FRAMES: usize = 12;
/// The longest stretch of sound transcribed, and the most transcript text kept.
const MAX_TRANSCRIBED_SECS: u32 = 15 * 60;
const MAX_TRANSCRIPT_BYTES: usize = 48 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
const FRAME_TIMEOUT: Duration = Duration::from_secs(30);
const TRANSCRIBE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const MAX_OUTPUT: u64 = 4 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    Video,
    Audio,
}

pub(crate) fn kind(name: &str) -> Option<Kind> {
    let ext = name.rsplit_once('.')?.1.to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "m4v" | "mov" | "webm" | "mkv" | "avi" => Some(Kind::Video),
        "mp3" | "m4a" | "wav" | "aac" | "flac" | "ogg" | "opus" => Some(Kind::Audio),
        _ => None,
    }
}

/// What preparing one file produced: frames to attach as images, and lines for the prompt.
#[derive(Debug, Default)]
pub(crate) struct Prepared {
    pub frames: Vec<PathBuf>,
    pub notes: Vec<String>,
}

/// `program` on PATH, or where Homebrew puts it (a Finder-launched app may lack those on PATH).
fn find_program(program: &str) -> Option<PathBuf> {
    let on_path = env::var_os("PATH")
        .map(|path| env::split_paths(&path).collect::<Vec<_>>())
        .unwrap_or_default();
    let extra = if cfg!(target_os = "macos") {
        vec![PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin")]
    } else {
        Vec::new()
    };
    on_path
        .into_iter()
        .chain(extra)
        .map(|dir| dir.join(program))
        .find(|candidate| crate::launcher::is_executable(candidate))
}

/// The whisper.cpp model `dial setup` downloads (`setup::deps::whisper_model_path`).
fn whisper_model(dial_home: Option<&Path>) -> Option<PathBuf> {
    let model = dial_home?.join("models").join("whisper").join("ggml-base.en.bin");
    model.is_file().then_some(model)
}

pub(crate) fn dial_home() -> Option<PathBuf> {
    env::var_os("DIAL_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
            env::var_os(key).filter(|s| !s.is_empty()).map(|h| PathBuf::from(h).join(".dial"))
        })
        .filter(|p| p.is_absolute())
}

fn run(program: &Path, args: &[&std::ffi::OsStr], timeout: Duration) -> Result<Vec<u8>, String> {
    let mut command = Command::new(program);
    command.args(args);
    crate::launcher::without_console(&mut command);
    let name = program.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let output = crate::launcher::run_captured(&mut command, timeout, MAX_OUTPUT, |e| format!("{name} could not start: {e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        let line = err.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no details");
        return Err(format!("{name} failed: {}", line.trim()));
    }
    Ok(output.stdout)
}

fn duration_secs(ffprobe: &Path, source: &Path) -> Result<f64, String> {
    let out = run(
        ffprobe,
        &["-v".as_ref(), "error".as_ref(), "-show_entries".as_ref(), "format=duration".as_ref(), "-of".as_ref(), "csv=p=0".as_ref(), source.as_os_str()],
        PROBE_TIMEOUT,
    )?;
    String::from_utf8_lossy(&out)
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|d| d.is_finite() && *d > 0.0)
        .ok_or_else(|| "its length could not be read".into())
}

/// Times for `count` frames spread evenly, each in the middle of its stretch.
pub(crate) fn frame_times(duration: f64, count: usize) -> Vec<f64> {
    (0..count).map(|i| duration * (i as f64 + 0.5) / count as f64).collect()
}

fn clock(secs: f64) -> String {
    let total = secs.max(0.0).round() as u64;
    format!("{}:{:02}", total / 60, total % 60)
}

fn sibling(source: &Path, suffix: &str) -> PathBuf {
    let mut name = source.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    source.with_file_name(name)
}

/// Keep the seek text passed to FFmpeg with each image; the decoded timestamp may differ.
fn extract_frames(ffmpeg: &Path, source: &Path, duration: f64, count: usize) -> Result<Vec<(PathBuf, String)>, String> {
    let mut frames = Vec::new();
    for (i, at) in frame_times(duration, count).into_iter().enumerate() {
        let out = sibling(source, &format!(".frame-{:02}.jpg", i + 1));
        let at_text = format!("{at:.3}");
        run(
            ffmpeg,
            &[
                "-v".as_ref(), "error".as_ref(), "-nostdin".as_ref(),
                "-ss".as_ref(), at_text.as_ref(), "-i".as_ref(), source.as_os_str(),
                "-frames:v".as_ref(), "1".as_ref(),
                "-vf".as_ref(), "scale='min(1280,iw)':-2".as_ref(),
                "-q:v".as_ref(), "4".as_ref(), out.as_os_str(),
            ],
            FRAME_TIMEOUT,
        )?;
        if out.is_file() {
            frames.push((out, at_text));
        }
    }
    if frames.is_empty() {
        return Err("no frames could be decoded".into());
    }
    Ok(frames)
}

/// Keep whisper.cpp's `[00:00:01.000 --> 00:00:04.000]  text` lines, without blank ones.
pub(crate) fn clean_transcript(raw: &str) -> String {
    let mut text = String::new();
    for line in raw.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if text.len() + line.len() + 1 > MAX_TRANSCRIPT_BYTES {
            text.push_str("[… transcript cut short …]\n");
            break;
        }
        text.push_str(line);
        text.push('\n');
    }
    text
}

fn transcribe(ffmpeg: &Path, whisper: &Path, model: &Path, source: &Path) -> Result<Option<PathBuf>, String> {
    let wav = sibling(source, ".speech.wav");
    let limit = MAX_TRANSCRIBED_SECS.to_string();
    let decoded = run(
        ffmpeg,
        &[
            "-v".as_ref(), "error".as_ref(), "-nostdin".as_ref(), "-i".as_ref(), source.as_os_str(),
            "-vn".as_ref(), "-t".as_ref(), limit.as_ref(), "-ar".as_ref(), "16000".as_ref(), "-ac".as_ref(), "1".as_ref(),
            "-f".as_ref(), "wav".as_ref(), wav.as_os_str(),
        ],
        FRAME_TIMEOUT * 4,
    );
    if let Err(problem) = decoded {
        let _ = fs::remove_file(&wav);
        // A video without a sound track is not a failure.
        return if problem.contains("does not contain any stream") { Ok(None) } else { Err(problem) };
    }
    let out = run(whisper, &["-m".as_ref(), model.as_os_str(), "-f".as_ref(), wav.as_os_str(), "-np".as_ref()], TRANSCRIBE_TIMEOUT);
    let _ = fs::remove_file(&wav);
    let text = clean_transcript(&String::from_utf8_lossy(&out?));
    if text.trim().is_empty() {
        return Ok(None);
    }
    let path = sibling(source, ".transcript.txt");
    fs::write(&path, text).map_err(|e| format!("the transcript could not be saved: {e}"))?;
    Ok(Some(path))
}

/// Prepare `source` (a private attachment copy). `frames` is how many frames to take (0 when the
/// model cannot view images). `shown` names files as the prompt does. Problems become notes, so
/// the prompt still goes out with the file itself.
pub(crate) fn prepare(source: &Path, kind: Kind, frames: usize, shown: &dyn Fn(&Path) -> String, dial_home: Option<&Path>) -> Prepared {
    let mut prepared = Prepared::default();
    let Some(ffmpeg) = find_program("ffmpeg") else {
        prepared.notes.push("not prepared: FFmpeg is not installed".into());
        return prepared;
    };
    if kind == Kind::Video && frames > 0 {
        let result = find_program("ffprobe")
            .ok_or_else(|| "ffprobe is not installed".to_owned())
            .and_then(|ffprobe| duration_secs(&ffprobe, source))
            .and_then(|duration| extract_frames(&ffmpeg, source, duration, frames).map(|f| (duration, f)));
        match result {
            Ok((duration, taken)) => {
                prepared.notes.push(format!(
                    "{} sampled frames from this ~{} video are attached as images. These are partial samples, not continuous coverage. Times are approximate requested seeks, not verified frame timestamps.",
                    taken.len(), clock(duration),
                ));
                for (path, seek) in taken {
                    prepared.notes.push(format!("Requested ~{seek} s: `{}`", shown(&path)));
                    prepared.frames.push(path);
                }
            }
            Err(problem) => prepared.notes.push(format!("no frames: {problem}")),
        }
    }
    match (find_program("whisper-cli"), whisper_model(dial_home)) {
        (Some(whisper), Some(model)) => match transcribe(&ffmpeg, &whisper, &model, source) {
            Ok(Some(path)) => prepared.notes.push(format!("speech transcript with timestamps: `{}`", shown(&path))),
            Ok(None) => prepared.notes.push("no speech found to transcribe".into()),
            Err(problem) => prepared.notes.push(format!("no transcript: {problem}")),
        },
        (None, _) => prepared.notes.push("no transcript: whisper.cpp is not installed".into()),
        (Some(_), None) => prepared.notes.push("no transcript: whisper.cpp's model is missing (set it up in Settings › Health & setup)".into()),
    }
    prepared
}

#[cfg(test)]
mod tests;
