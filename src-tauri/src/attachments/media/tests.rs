use super::*;

#[test]
fn names_say_video_or_audio() {
    assert_eq!(kind("Kapture.MP4"), Some(Kind::Video));
    assert_eq!(kind("memo.m4a"), Some(Kind::Audio));
    assert_eq!(kind("notes.md"), None);
    assert_eq!(kind("mp4"), None);
}

#[test]
fn frames_sit_in_the_middle_of_even_stretches() {
    assert_eq!(frame_times(60.0, 3), vec![10.0, 30.0, 50.0]);
    assert_eq!(clock(83.4), "1:23");
}

#[test]
fn transcripts_drop_blank_lines_and_stay_bounded() {
    assert_eq!(clean_transcript("\n [00:00.000 --> 00:02.000]  Hi\n\n"), "[00:00.000 --> 00:02.000]  Hi\n");
    let long = "word ".repeat(200) + "\n";
    let cut = clean_transcript(&long.repeat(400));
    assert!(cut.len() <= MAX_TRANSCRIPT_BYTES + 64 && cut.ends_with("[… transcript cut short …]\n"));
}

/// Real FFmpeg on a generated clip: skipped where FFmpeg isn't installed.
#[test]
fn a_video_yields_its_frames_and_notes() {
    let (Some(ffmpeg), Some(_)) = (find_program("ffmpeg"), find_program("ffprobe")) else { return };
    let dir = tempfile::tempdir().unwrap();
    let clip = dir.path().join("1-clip.mp4");
    let made = std::process::Command::new(&ffmpeg)
        .args(["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=4:size=320x240:rate=10", "-pix_fmt", "yuv420p"])
        .arg(&clip)
        .status()
        .unwrap();
    assert!(made.success());
    let relative = ".dial-attachments-test";
    let shown = |p: &Path| format!("{relative}/{}", p.file_name().unwrap().to_string_lossy());
    // No Dial home: frames only, and the note says why there is no transcript.
    let prepared = prepare(&clip, Kind::Video, 3, &shown, None);
    assert_eq!(prepared.frames.len(), 3, "{:?}", prepared.notes);
    assert!(prepared.notes[0].contains("partial samples, not continuous coverage"));
    assert!(prepared.notes[0].contains("approximate requested seeks"));
    for (i, seek) in ["0.667", "2.000", "3.333"].into_iter().enumerate() {
        let file = format!("1-clip.mp4.frame-{:02}.jpg", i + 1);
        let frame = dir.path().join(&file);
        assert_eq!(prepared.frames[i], frame);
        assert!(frame.is_file());
        assert_eq!(prepared.notes[i + 1], format!("Requested ~{seek} s: `{relative}/{file}`"));
    }
    assert!(prepared.notes[4].starts_with("no transcript"), "{:?}", prepared.notes);
    // Transcript-only (a model without vision) takes no frames.
    let audio_only = prepare(&clip, Kind::Video, 0, &shown, None);
    assert!(audio_only.frames.is_empty());
}
