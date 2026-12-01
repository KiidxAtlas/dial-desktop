// Browser UI preview (`npm run preview:ui`): the real app with a stand-in for the Tauri backend,
// fed the Rust design-preview fixtures (`src-tauri/examples/ui_preview_fixtures.rs`). Not part of
// the app build.
//
//   ?state=session    a turn mid-run, waiting on an approval (the default)
//   ?state=idle       the same conversation, finished
//   ?state=approvals  three requests waiting at once
//   ?state=long       long project, session and file names
//   ?state=offline    the engine could not start
//   ?state=empty      a new session
//   ?state=question   the agent asking a question
//   &theme=light|dark  the theme (otherwise the system's)
//   &turns=N           repeat the conversation until it has N turns, for speed work
//   &sessions=N        N sessions in the sidebar
//   &check            outline anything that runs past the edge of its pane (see __uiCheck)
//
// `__preview.stream(ms, chars)` streams an answer as the engine does (one patch per frame) and
// resolves to the frame times it measured.
//
// In the console, `__preview.snap` is the snapshot on screen; assign a changed copy to publish it.
export async function startPreview() {
  document.title = 'Dial UI preview';
  const params = new URLSearchParams(location.search);
  const state = params.get('state') || 'session';
  const base = ['empty', 'question'].includes(state) ? state : 'session';
  const response = await fetch(`/.tmp/ui-preview/${base}.json`);
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('No UI preview fixtures. Run npm run preview:ui -- --fixtures, then reload.');
  }
  let snap = await response.json();
  snap.connection = { state: 'live', model: 'claude-sonnet-4-5', engineVersion: 'preview' };
  const LONG = 'a-really-long-project-name-that-keeps-going-for-overflow-testing';
  const variants = {
    idle(s) {
      s.turnRunning = false;
      s.approvals = [];
      for (const e of s.entries) if (e.state === 'running') Object.assign(e, { state: 'succeeded', progress: null });
    },
    approvals(s) {
      s.approvals = [
        ...s.approvals,
        { approvalId: 'preview-2', tool: 'write_file', summary: 'src/server/limiter.rs\n+ 42 lines' },
        { approvalId: 'preview-3', tool: 'bash', summary: 'cargo test -p server limiter -- --nocapture' },
      ];
    },
    long(s) {
      s.title = 'Investigate why the rate limiter rejects bursts from authenticated clients behind the corporate proxy';
      s.workspace = { root: `/Users/demo/code/${LONG}`, display: `~/code/${LONG}`, name: LONG };
      for (const session of s.sessions) session.title += ' — with a much longer title than usual to test truncation';
    },
    offline(s) {
      s.turnRunning = false;
      s.approvals = [];
      s.connection = { state: 'failed', problem: 'other', error: 'dial rpc exited with status 1: address already in use' };
    },
  };
  variants[state]?.(snap);
  // Stress sizes: the fixture's first turn repeated, with distinct keys and a little varied text.
  const turns = Number(params.get('turns')) || 0;
  if (turns > 0 && snap.entries?.length) {
    const second = snap.entries.findIndex((e, i) => i > 0 && e.kind === 'user');
    const first = snap.entries.slice(0, second < 0 ? snap.entries.length : second);
    const rest = snap.entries.slice(first.length);
    const copies = [];
    for (let n = 0; n < turns; n++) {
      for (const e of first) {
        const copy = { ...e };
        if (copy.key) copy.key = `${copy.key}:${n}`;
        if (copy.kind === 'user') copy.text = `${n + 1}. ${copy.text}`;
        copies.push(copy);
      }
    }
    snap.entries = [...copies, ...rest];
  }
  const many = Number(params.get('sessions')) || 0;
  for (let n = snap.sessions.length; n < many; n++) {
    snap.sessions.push({ ...snap.sessions[snap.sessions.length - 1], id: `preview-many-${n}`, title: `Earlier session ${n}: ${['fix the build', 'review the parser', 'draft release notes'][n % 3]}`, meta: `Oct ${1 + (n % 28)} · ${5 + (n % 40)} messages`, pinned: false, selected: false });
  }
  // The session on screen carries the same state in the sidebar's list, as the engine reports it.
  for (const session of snap.sessions ?? []) {
    if (!session.selected) continue;
    session.running = !!snap.turnRunning;
    session.waiting = (snap.approvals?.length ?? 0) > 0 || !!snap.question;
  }

  const theme = params.get('theme');
  if (theme === 'light' || theme === 'dark') {
    try {
      const prefs = JSON.parse(localStorage.getItem('dial.appearance') || '{}');
      localStorage.setItem('dial.appearance', JSON.stringify({ ...prefs, theme }));
    } catch {}
  }

  let seq = 1;
  const callbacks = new Map();
  let nextCallback = 1;
  const listeners = {};
  const emit = (event, payload) => (listeners[event] || []).forEach((id) => callbacks.get(id)?.({ event, id: 0, payload }));
  const publish = () => emit('snapshot', { seq: ++seq, base: seq - 1, full: JSON.parse(JSON.stringify(snap)) });
  /** Send only what changed, as the app does while text streams. */
  const patch = (change) => {
    const { entriesFrom, entriesTail, ...fields } = change;
    Object.assign(snap, fields);
    if (entriesFrom !== undefined) snap.entries = snap.entries.slice(0, entriesFrom).concat(entriesTail ?? []);
    emit('snapshot', { seq: ++seq, base: seq - 1, patch: JSON.parse(JSON.stringify(change)) });
  };
  /** Stream a Markdown answer for `ms`, `chars` per frame; resolves to the frame times seen. */
  const stream = (ms = 3000, chars = 24) => new Promise((done) => {
    const source = 'The limiter keeps one **token bucket** per client key. Each request takes a token; an empty bucket answers `429` with `Retry-After`.\n\n- Buckets refill at the configured rate\n- Idle buckets are dropped after ten minutes\n\n```rust\nfn take(&mut self, now: Instant) -> bool {\n    self.refill(now);\n    if self.tokens >= 1.0 { self.tokens -= 1.0; true } else { false }\n}\n```\n\n';
    const at = snap.entries.length;
    const frames = [];
    let text = '', last = performance.now();
    const start = last;
    patch({ turnRunning: true, entriesFrom: at, entriesTail: [{ kind: 'assistant', text, reasoning: '', streaming: true, abandoned: false }] });
    const step = (now) => {
      frames.push(now - last);
      last = now;
      const finished = now - start >= ms;
      text += source.repeat(40).slice(text.length, text.length + chars);
      patch({ turnRunning: !finished, entriesFrom: at, entriesTail: [{ kind: 'assistant', text, reasoning: '', streaming: !finished, abandoned: false }] });
      if (finished) done(frames.slice(1));
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  // Model the native tab state, not page content, for the UI-only preview.
  let lastTab = 1, activeTab = 1;
  const blankTab = id => ({ id, title: '', url: 'about:blank' });
  const tabs = [blankTab(1)];
  const browserState = () => ({ ...tabs.find(t => t.id === activeTab), activeTab, tabs: tabs.map(t => ({ ...t })), loading: false });
  const recent = [
    { root: '/Users/demo/code/site', name: 'site', display: '~/code/site' },
    { root: `/Users/demo/code/${LONG}`, name: LONG, display: `~/code/${LONG}` },
  ];
  window.__preview = { get snap() { return snap; }, set snap(value) { snap = value; publish(); }, publish, patch, stream, calls: [] };
  window.__dialDevInternals = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    transformCallback(callback) { const id = nextCallback++; callbacks.set(id, callback); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(path) { return path; },
    async invoke(cmd, args) {
      window.__preview.calls.push(cmd);
      if (cmd === 'plugin:event|listen') { (listeners[args.event] ||= []).push(args.handler); return args.handler; }
      if (cmd === 'plugin:event|unlisten') return null;
      if (cmd === 'snapshot') return { seq, snapshot: JSON.parse(JSON.stringify(snap)) };
      if (cmd === 'browser_state') return browserState();
      if (cmd === 'browser_tab' || cmd === 'browser_show') {
        if (args.action === 'new') tabs.push(blankTab(activeTab = ++lastTab));
        else if (args.action === 'select') activeTab = args.id;
        else if (args.action === 'close') {
          const index = tabs.findIndex(t => t.id === args.id);
          if (index >= 0) tabs.splice(index, 1);
          if (!tabs.length) tabs.push(blankTab(++lastTab));
          if (activeTab === args.id) activeTab = tabs[Math.min(index, tabs.length - 1)].id;
        } else if (args.url) tabs.find(t => t.id === activeTab).url = args.url;
        if (args.action || args.url) emit('browser', browserState());
        return browserState();
      }
      if (cmd === 'recent_workspaces') return recent;
      if (cmd === 'board_usb_devices') return [
        { product: 'Pixel', kind: 'Android device', usb_id: '18d1:4ee2', location: '1:2', functions: ['Android debugging (ADB)', 'Imaging / media transfer'], speed: '480 Mb/s', interfaces: ['#0: 06/01/01', '#1: ff/42/01'] },
        { product: 'Travel drive', kind: 'Mass storage', usb_id: '1234:5678', location: '1:3', functions: ['Mass storage'], speed: '5 Gb/s', interfaces: ['#0: 08/06/50'] },
        { product: 'iPad', kind: 'iPad', usb_id: '05ac:12a8', location: '1:4', functions: [], speed: null, interfaces: [] },
      ];
      if (cmd === 'board_android_battery') return { percent: 76, usb_powered: true, temperature_c: 24.8, voltage_mv: 4050 };
      if (cmd === 'board_apple_info') return { model: 'iPad13,4', os_version: '18.1' };
      if (cmd === 'board_ports') return [
        { path: '/dev/cu.usbmodem-demo', transport: 'usb', product: 'Demo sensor', manufacturer: 'Demo Labs', serial_number: 'DEMO0001', usb_id: '2e8a:0005', kind: 'Raspberry Pi RP2040/RP2350', hint: 'Often MicroPython or CircuitPython: open the console and press Enter (or Ctrl-C) for a >>> prompt.' },
        { path: '/dev/cu.usbmodem2101', transport: 'usb', product: 'USB JTAG/serial debug unit', manufacturer: 'Espressif', serial_number: 'DEMO:C6', usb_id: '303a:1001', kind: 'Espressif ESP32 (native USB)', hint: 'Shows the boot log and app output; MicroPython builds give a >>> prompt.' },
        { path: '/dev/cu.usbmodemflip_Demo1', transport: 'usb', product: 'Flipper Demo', manufacturer: 'Flipper Devices Inc.', serial_number: 'flip_Demo', usb_id: '0483:5740', kind: 'Flipper Zero', hint: 'Has a command line: open the console, press Enter, then type help.' },
        { path: '/dev/cu.Bluetooth-Incoming-Port', transport: 'bluetooth', product: null, manufacturer: null, serial_number: null, usb_id: null, kind: null, hint: null },
      ];
      if (cmd === 'board_connect') {
        // A stand-in MicroPython board: prints a reading twice a second and echoes what it is sent.
        const id = (window.__preview.boardId = (window.__preview.boardId || 0) + 1); let n = 0;
        const say = (text) => emit('board-serial', { kind: 'data', id, bytes: [...new TextEncoder().encode(text)] });
        clearInterval(window.__preview.board);
        emit('board-serial', { kind: 'opened', id, path: args.path, baud: args.baud });
        window.__preview.board = setInterval(() => say(`temp=${(21 + 3 * Math.sin(n++ / 4)).toFixed(2)} hum=${40 + (n % 7)}\r\n`), 500);
        window.__preview.boardSay = say;
        setTimeout(() => say(/2101/.test(args.path) ? 'ESP-ROM:esp32c6-20220919\r\nBuild:Sep 19 2022\r\nrst:0x15 (USB_UART_HPSYS),boot:0x6c (SPI_FAST_FLASH_BOOT)\r\n' : '\x1b[32mDemo firmware 1.0\x1b[0m\r\n>>> '), 50);
        return id;
      }
      if (cmd === 'board_live' || cmd === 'board_job') return null;
      if (cmd === 'board_write') { window.__preview.boardSay?.(String.fromCharCode(...args.data).replace(/\r/g, '\r\n')); return null; }
      if (cmd === 'board_disconnect') { clearInterval(window.__preview.board); emit('board-serial', { kind: 'closed', id: args.id, reason: null }); return null; }
      if (cmd === 'board_project' || cmd === 'board_project_set') {
        const usual = { build: 'pio run', upload: 'pio run -t upload --upload-port {port}' };
        if (cmd === 'board_project_set') window.__preview.boardCommands = args.commands;
        const own = window.__preview.boardCommands;
        return { toolchain: 'PlatformIO', commands: own || usual, custom: !!own, needs: 'Needs PlatformIO Core (pip install platformio).', python: false, sources: ['src/main.cpp', 'src/blink.py', 'platformio.ini'] };
      }
      if (cmd === 'read_file' || cmd === 'write_file') {
        const files = (window.__preview.boardFiles ||= {
          'src/main.cpp': '#include <Arduino.h>\n\nvoid setup() {\n  Serial.begin(115200);\n  pinMode(LED_BUILTIN, OUTPUT);\n}\n\nvoid loop() {\n  digitalWrite(LED_BUILTIN, !digitalRead(LED_BUILTIN));\n  Serial.printf("temp=%.2f\\n", readTemp());\n  delay(500);\n}\n',
          'src/blink.py': 'from machine import Pin\nled = Pin(25, Pin.OUT)\nled.toggle()\nprint("toggled")\n',
          'platformio.ini': '[env:pico]\nplatform = raspberrypi\nboard = pico\nframework = arduino\n',
        });
        if (cmd === 'write_file') files[args.path] = args.content;
        const text = files[args.path] ?? '';
        return { path: args.path, text, size: text.length, truncated: false, sha256: `${text.length}-${[...text].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}` };
      }
      if (cmd === 'board_job_start') {
        const id = (window.__preview.jobId = (window.__preview.jobId || 0) + 1);
        const fails = /readTemp/.test(window.__preview.boardFiles?.['src/main.cpp'] ?? 'readTemp');
        const job = { id, action: args.upload ? 'upload' : 'build', command: args.upload ? `pio run -t upload --upload-port ${args.port}` : 'pio run', running: true, code: null, log: '' };
        const lines = fails
          ? ['Processing pico (platform: raspberrypi; board: pico)\n', 'Compiling .pio/build/pico/src/main.cpp.o\n', "src/main.cpp:10:32: error: 'readTemp' was not declared in this scope\n", '*** [.pio/build/pico/src/main.cpp.o] Error 1\n']
          : ['Processing pico (platform: raspberrypi; board: pico)\n', 'Compiling .pio/build/pico/src/main.cpp.o\n', 'Linking .pio/build/pico/firmware.elf\n', ...(args.upload ? ['Uploading .pio/build/pico/firmware.uf2\n', 'Wrote 73216 bytes\n'] : []), '========= [SUCCESS] Took 3.21 seconds =========\n'];
        setTimeout(() => emit('board-job', { kind: 'started', job }), 0);
        lines.forEach((text, i) => setTimeout(() => emit('board-job', { kind: 'data', id, text }), 150 * (i + 1)));
        setTimeout(() => emit('board-job', { kind: 'exit', id, code: fails ? 1 : 0 }), 150 * (lines.length + 1));
        return job;
      }
      if (cmd === 'board_job_stop' || cmd === 'board_put') return null;
      if (cmd === 'board_run') return /toggle/.test(args.code) ? { stdout: 'toggled\n', stderr: '', finished: true } : { stdout: '', stderr: 'Traceback (most recent call last):\n  File "<stdin>", line 1, in <module>\nNameError: name \'x\' isn\'t defined\n', finished: true };
      if (cmd === 'board_reset' || cmd === 'board_break' || cmd === 'board_lines') return null;
      if (cmd === 'board_capture') {
        if (args.line) {
          const text = `Demo firmware received: ${args.line.text}`;
          return { text, bytes: new TextEncoder().encode(text).length, capped: false };
        }
        const text = window.__preview.calls.filter(c => c === cmd).length % 2
          ? 'Boot complete\nSensor ready\ntemp=21.4\ntemp=22.0\ntemp=21.7\ntemp=22.6'
          : 'Boot complete\nSensor retry\ntemp=21.4\ntemp=24.0\ntemp=25.7\ntemp=26.6';
        return { text, bytes: text.length, capped: false };
      }
      if (cmd === 'models') return ['mlx', 'gguf'].map(format => ({ provider: 'mlx', modelId: `demo/${format}`, label: `Example chat · ${format.toUpperCase()}`, local: true }));
      if (cmd.endsWith('_list')) return [];
      if (cmd === 'read_transcript_image') {
        const name = args.path.split('/').pop();
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#e8744f"/><stop offset="1" stop-color="#5b4bd6"/></linearGradient></defs><rect width="256" height="256" rx="48" fill="url(#g)"/><circle cx="128" cy="128" r="56" fill="none" stroke="#fff" stroke-width="14"/></svg>`;
        return { path: args.path, name, url: `data:image/svg+xml,${encodeURIComponent(svg)}` };
      }
      if (cmd === 'resume') {
        snap.sessions.forEach((s) => (s.selected = s.id === args.sessionId));
        snap.sessionId = args.sessionId;
        publish();
        return null;
      }
      if (cmd === 'engine_call') {
        if (args.method === 'runtime_update') {
          const id = 'llama-cpp';
          const receipt = 'preview-runtime-update-receipt';
          if (args.params?.action === 'check') return { rows: [
            { id, status: 'Available', detail: '1.0 → 1.1 (Homebrew)' },
            { id: 'browser-runtime', status: 'Manual', detail: 'Installed with Dial.' },
          ] };
          if (args.params?.action === 'review' && args.params.id === id) return {
            detail: `llama-cpp: Available — 1.0 → 1.1 (Homebrew)\nDestination: /opt/homebrew/bin/llama-server\nargv: "/opt/homebrew/bin/brew" ["upgrade", "llama.cpp"]\nenv: []\nOnly if approved: /setup update ${id} yes`,
            receipt,
          };
          if (args.params?.action === 'apply' && args.params.id === id && args.params.receipt === receipt)
            return { detail: 'Simulated update complete' };
          throw new Error('Review the demo update first.');
        }
        const fixtures = {
          project_understanding: {
            coverage_partial: true, indexed_files: 8, saved_findings: 1,
            synthesis: { status: 'model observations; source and dependency freshness checked, semantics unverified', partial: true, indexed_files: 8, supplied_files: 3,
              sections: [
                { id: 'limiter', kind: 'component', title: 'Request rate limiter', summary: 'The router checks a per-client token bucket before running authenticated handlers.', status: 'fresh', source_status: 'unchanged', sources: [{ path: 'src/server/limiter.rs', digest: 'demo-limiter' }] },
                { id: 'router', kind: 'entry_point', title: 'HTTP routing', summary: 'The shared router wires the limiter into the API routes.', status: 'stale', source_status: 'changed', sources: [{ path: 'src/server/router.rs', digest: 'demo-router' }] },
              ], unknowns: ['Do background requests share the same quota?'],
            },
            findings: [{ topic: 'Rate limiter tests', summary: 'Tests can inject a clock to avoid timing-dependent failures.', status: 'unchecked', source_status: 'fresh', behavior_status: 'unverified', sources: [{ path: 'tests/limiter.rs', digest: 'demo-tests' }] }],
            files: ['src/server/limiter.rs', 'src/server/router.rs', 'src/server/auth.rs', 'src/main.rs', 'src/lib.rs', 'tests/limiter.rs', 'tests/router.rs', 'Cargo.toml'].map((path, i) => ({ path, outline: i === 0 ? 'struct TokenBucket\nfn take' : '', status: i === 1 ? 'stale' : 'fresh' })),
          },
          memory: args.params?.command === 'view' ? { view: { banks: [
            { scope: 'project', total: 1, facts: [{ ref: '1', revision: 1, content: 'Use the fake clock in rate-limiter tests.' }] },
            { scope: 'global', total: 0, facts: [] },
          ] } } : args.params?.command?.startsWith('search ') ? { entries: [{ content: 'Use the fake clock in rate-limiter tests.' }].filter(f => f.content.toLowerCase().includes(args.params.command.slice(7).toLowerCase())) } : { backend: 'provenance', active: true },
          training_status: { format: args.params?.model === 'demo/gguf' ? 'gguf' : 'mlx', gguf_file: args.params?.model === 'demo/gguf' ? '/models/example.gguf' : null, unavailable: args.params?.model === 'demo/gguf' ? 'GGUF weights cannot be trained in place. Prepare a separate checkpoint or choose the matching MLX source weights.' : null, enabled: true, compute_paused: false, paused: false, minimum: 24, validation_minimum: 1, verified_turns: 4, approved_snapshots: 12, job: null, version: null },
          stats: { report: { by_tool: [
            { tool: 'bash', calls: 20, avg_ms: 300, error_breakdown: { command_or_check: 3, execution_failure: 1, unclassified: 0 } },
            { tool: 'edit', calls: 12, avg_ms: 50, error_breakdown: { command_or_check: 0, execution_failure: 2, unclassified: 1 } },
          ] } },
          list_hooks: {
            events: ['session_start', 'session_end', 'user_prompt_submit', 'pre_tool_use', 'post_tool_use', 'stop'],
            hooks: [
              { event: 'pre_tool_use', matcher: 'bash', command: ['./scripts/guard.sh', '--strict'], timeout_secs: 30, fails_closed: true },
              { event: 'stop', command: ['osascript', '-e', 'display notification "Dial finished"'], timeout_secs: 0, fails_closed: false },
            ],
          },
          ssh_hosts: { hosts: [
            { name: 'build-box', host: '10.0.0.9', user: 'ops', port: 2222, key: null, origin: 'dial', source: null },
            { name: 'pi', host: 'raspberrypi.local', user: 'pi', port: null, key: '~/.ssh/id_ed25519', origin: 'ssh_config', source: '/Users/demo/.ssh/config' },
          ] },
          list_worktrees: { repository: true, worktrees: [
            { path: '/Users/demo/code/site', branch: 'main', head: '7af2f53ab798', primary: true, current: true, bare: false, detached: false, locked: false },
            { path: '/Users/demo/code/site-wt/rate-limit', branch: 'fix/rate-limit', head: 'ffe0adcffce8', primary: false, current: false, bare: false, detached: false, locked: false },
          ] },
          import_candidates: { source: 'claude', candidates: [
            { id: '3f2a9c1e', title: 'Fix flaky limiter test', path: '/Users/demo/.claude/projects/site/3f2a9c1e.jsonl', modified: 1764000000 },
          ] },
          computer_status: { enabled: true, max_width: 1440, max_height: 900, capabilities: { backend: 'macos', capturePermission: 'denied', inputPermission: 'granted' }, unavailable: null },
          session_tree: { session_id: 'demo', nodes: [
            { id: 'a', parent: null, depth: 0, kind: 'user', text: 'Why does the limiter test flake?', label: null, ts: '2026-11-25T08:00:00Z', on_active_branch: true, current: false, children: 2 },
            { id: 'b', parent: 'a', depth: 1, kind: 'assistant', text: 'The clock is read twice per request…', label: 'diagnosis', ts: '2026-11-25T08:01:00Z', on_active_branch: true, current: true, children: 0 },
            { id: 'c', parent: 'a', depth: 1, kind: 'user', text: 'Try a fake clock instead', label: null, ts: '2026-11-25T08:03:00Z', on_active_branch: false, current: false, children: 0 },
          ] },
        };
        const settings = {
          model_profiles: { fast: { provider: 'openai', model: 'gpt-5-mini', reasoning_effort: 'low' }, deep: { provider: 'anthropic', model: 'claude-opus-4', reasoning_effort: 'high', context_window: 200000 } },
          model_profile: 'deep',
          integrations: ['computer'],
        };
        if (args.method in fixtures) return fixtures[args.method];
        if (args.method === 'get_settings' && args.params?.key in settings) return { key: args.params.key, value: settings[args.params.key], scope: 'global' };
      }
      if (cmd === 'relay') return { bind: args.action === 'start' ? args.bind : null };
      if (cmd === 'file_git_log') return [
        { sha: '7af2f53ab7981c2d', subject: 'Keep the limiter clock monotonic', author: 'Ada', date: '2026-11-25T08:00:00Z', refs: 'HEAD -> main' },
        { sha: 'ffe0adcffce81a90', subject: 'Add rate limiter', author: 'Bo', date: '2026-11-24T08:00:00Z', refs: '' },
      ];
      // A repository whose uncommitted changes are the session's edits, in a Rust project.
      if (cmd === 'file_git_status') return { repo: true, branch: 'feature/rate-limit', nestedRepos: [], files: [
        { path: 'src/server/limiter.rs', status: 'U', added: 95, removed: 0, unstaged: true },
        { path: 'src/server/router.rs', status: 'M', added: 4, removed: 1, unstaged: true },
      ] };
      if (cmd === 'file_git_stash') return [];
      // A few engine settings across the engine's tabs, so the Settings menu can be laid out.
      if (cmd === 'settings') {
        const row = (key, label, tab, section, value, def, control = { type: 'toggle' }) => ({
          key, label, description: `Preview of ${label.toLowerCase()}.`, tab, section, control, value, default: def,
          modified: value !== def, redacted: false, restart: false, source: value !== def ? 'global' : undefined,
        });
        const pick = (...values) => ({ type: 'select', options: values.map((value) => ({ value, label: value })) });
        return {
          tabs: ['Common', 'Appearance', 'Keys', 'Model', 'Connections', 'Safety', 'Tools', 'Memory', 'Learning', 'Experimental', 'Advanced'],
          settings: [
            row('ui.show_turn_stats', 'Show turn stats', 'Common', 'Common', true, true),
            row('ui.show_thinking', 'Show reasoning', 'Appearance', 'Transcript', false, true),
            row('input.enter_while_busy', 'Enter while Dial works', 'Keys', 'Input', 'queue', 'queue', pick('queue', 'steer')),
            row('thinking_auto', 'Auto thinking', 'Model', 'Requests', true, false),
            row('mcp_settings.autostart', 'Start MCP servers with a session', 'Connections', 'MCP', true, true),
            row('approval', 'Ask before acting', 'Safety', 'Approvals', 'ask', 'ask', pick('readonly', 'ask', 'write', 'auto')),
            row('sandbox.mode', 'Sandbox', 'Safety', 'Sandbox', 'dev', 'off', pick('off', 'dev', 'strict')),
            row('web.search_provider', 'Web search', 'Tools', 'Web', 'auto', 'auto', pick('auto', 'brave', 'duckduckgo')),
            row('memory.enabled', 'Remember facts across sessions', 'Memory', 'Memory', true, true),
            row('memory.auto_recall', 'Recall facts automatically', 'Memory', 'Memory', false, true),
            row('learning.enabled', 'Learn from sessions', 'Learning', 'Learning', false, false),
            row('experimental.workers', 'Background workers', 'Experimental', 'Experimental', true, false),
            row('runtime.threads', 'Runtime threads', 'Advanced', 'Runtime', 'auto', 'auto', pick('auto', '4', '8')),
          ],
        };
      }
      if (cmd === 'list_dir') return args.path ? [] : [
        { name: 'src', path: 'src', dir: true },
        { name: 'Cargo.toml', path: 'Cargo.toml', dir: false },
        { name: 'README.md', path: 'README.md', dir: false },
      ];
      return null;
    },
  };
  window.__dialDevEventInternals = { unregisterListener() {} };

  /**
   * Elements that run past the right edge of their pane (sidebar, conversation, inspector,
   * settings) or the window without a scrolling or clipping box in between: the overflow a
   * reader sees as cut-off text or controls. Returns short descriptions; with `outline`, marks them.
   */
  window.__uiCheck = (outline = false) => {
    const found = [];
    const panes = '.sidebar, .main, .inspector, .settings, .welcome, [role="dialog"]';
    for (const el of document.querySelectorAll('#app *, body > [role], .overlay *')) {
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height || getComputedStyle(el).visibility === 'hidden') continue;
      const pane = el.closest(panes);
      const limit = pane && pane !== el ? pane.getBoundingClientRect().right : window.innerWidth;
      if (box.right <= limit + 1) continue;
      let clipped = false;
      for (let up = el.parentElement; up && up !== pane; up = up.parentElement) {
        if (getComputedStyle(up).overflowX !== 'visible') { clipped = true; break; }
      }
      if (clipped) continue;
      if (el.parentElement && el.parentElement.getBoundingClientRect().right > limit + 1 && found.some((f) => f.el === el.parentElement)) continue;
      found.push({ el, what: `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent || '').trim().slice(0, 40)}" +${Math.round(box.right - limit)}px` });
      if (outline) el.style.outline = '2px solid red';
    }
    return found.map((f) => f.what);
  };
  // Startup awaits the fixture and app imports, so the page load event may already have fired.
  if (params.has('check')) return () => setTimeout(() => {
    const problems = window.__uiCheck(true);
    console[problems.length ? 'warn' : 'info'](`UI check: ${problems.length} overflowing element(s)`, problems);
  }, 800);
}
