# Dial compatibility matrix

[`compatibility-matrix.json`](compatibility-matrix.json) is the checklist of shipped Desktop and CLI targets and the user-facing scenarios to qualify on them. `pr`, `native`, and `release` describe the intended test lane, **not** a claim that the scenario is automated, required by branch protection, or passing. Existing CI remains in place. The new validation is a matrix inventory check, not an end-to-end suite.

From `dial-desktop`:

```sh
node --test scripts/compatibility.test.mjs
node scripts/compatibility.mjs
node scripts/compatibility.mjs --engine ../dial-engine
```

The report expands every applicable scenario × shipped target. Without an engine checkout it checks the Desktop release workflow only; `--engine` also checks the CLI against its release workflow. The expanded entries are a checklist, not test results. Keep a run record for native and release checks: scenario ID, exact commit/artifact, result (`pass`, `fail`, `not run`, or `unsupported` after checking refusal), observed OS build, architecture, and relevant backend (e.g. Wayland/X11 or WebView version). Emulation, cross-compilation, mocks and preview UI are not native evidence. A skipped or unavailable supported case stays `not run`. In particular, the CLI Intel release build currently uses Rosetta for smoke, not a native Intel test run.

| Lane | How to execute it |
| --- | --- |
| PR | Existing native CI plus deterministic test fixtures and a short shared set of end-to-end scenarios as they are implemented. Use the real runtime where it matters, not a live model provider. |
| Native | Interactive clean sessions or disposable VMs. Include oldest supported OS versions once defined, architecture, real grants/revocation, default and alternative supported display/browser/process backends, and cold setup. |
| Release | Run the exact packages for all listed targets, including CLI on Alpine for musl. Do clean install/first launch and prior-release upgrade on separate snapshots. |

## What existing checks cover (and what they do not)

- [Desktop CI](../.github/workflows/ci.yml) runs JS and Rust tests on all three OSes. `turnReview`, `undoReport`, `watchCommand`, `integrations`, and `browserPreview` tests cover helper behavior, not a real edit-and-undo, monitor wake, permission prompt, or screen capture. Native Git revert checks do not prove engine checkpoint undo.
- `npm run test:ui` renders Desktop Vue journeys in Chromium. The PR workflow also selects these journeys in Playwright WebKit on Linux and macOS. They cover settings, session actions, questions, companion behavior and checkpoint review, including invalidation after worker replacement. The browser preview mocks Tauri IPC and does not exercise native WebViews or the real Engine.
- The Desktop PR workflow runs `scripts/browser-panel-smoke.py` against the real Browser panel via its stdio MCP bridge on all three OS families. It checks navigation, input, per-tab state, and refusal for the wrong workspace and after exit. macOS and Windows must return a PNG; Linux must explicitly refuse capture without returning image data. Linux uses a virtual X11 display, not Wayland. This test uses the Desktop preview shell with a real WebView and bridge; it does **not** establish generic MCP server compatibility, installed-app behavior, or ARM64 coverage beyond the default runner.
- Before bundling, the release workflow runs `engine_lifecycle` against the fetched, verified Engine on each release target. It uses the real Desktop Rust worker and a loopback provider to check denial and approval, interruption, one-writer ownership, checkpoint review, conflict refusal, and exact CRLF restoration without rewinding chat. A separate test kills the Engine mid-turn, checks the unknown outcome, resumes persisted history, and requires the first inference after recovery to be the explicit follow-up. These tests do not drive the native review UI, test OS consent, or install the package. With Python 3 installed: `DIAL_TEST_ENGINE=/absolute/path/to/dial cargo test --locked --manifest-path src-tauri/Cargo.toml --test engine_lifecycle -- --ignored`.
- The opt-in [private chat startup and reopen check](sessions.md#opening-a-session) uses the
  Desktop backend, a real Engine, and a scripted local provider. It sends to two distinct chats,
  stops the workers, and reopens the first chat by exact session ID. It does not launch a WebView
  or exercise a packaged install.
- The Engine runs Linux sandbox probes, focused macOS and Windows native test contracts, and release artifact smoke tests. Its loopback HTTP/SSE tests check credential refusal, notification-stream recovery, and expired-session recovery without replaying the failed call. A real stdio child-process test checks automatic reconnect and catalog refresh before another call. These fixtures do not qualify live services or the installed Desktop/Engine pair. Follow the Engine’s OS docs for differences such as ConPTY EOF, Linux capture portal limits, and Windows sandbox modes.
- Highest-priority missing end-to-end checks: native Desktop review UI → Engine undo, OS permission denial/revocation, one-shot monitor wake in Desktop, and packaged install/upgrade on every shipped target. No minimum OS version, distro beyond the CI baseline, or full graphics/VM support is inferred from the shipped architecture list.

When adding a platform-facing feature, add its success case, denial/failure case and any backend-specific limitation here. Prefer focused tests for filesystem edge cases (junctions, symlinks, case, locks, Unicode), time/race cases (expiry, restart, stale replies), and unsupported capabilities. Use the GUI only where the behavior depends on the GUI or the real OS session.
