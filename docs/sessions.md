# Sessions in Dial Desktop

How the sidebar lists sessions and what happens when you open one.

## The sidebar

Sessions are grouped, top to bottom. Filed chats appear in their folders instead of the status, pin or age groups.

| Group | What is in it |
| --- | --- |
| **Needs you** | Sessions waiting for an approval or answer, in any engine. |
| **Working** | Sessions running a turn, in any engine. |
| **Pinned** | Pinned sessions that are idle. |
| **Chat folders** | Chats you've filed, including working, waiting and pinned chats. |
| **Recents** | Every other session with messages or a saved draft, newest activity first. When they span more than one age, Recents splits into **Today**, **Yesterday**, **This week** and **Older**. |
| **New session** | The blank session on screen, until it has a message or a draft. |

A working or waiting row says so under its title, even inside a folder; the session on screen names
its question, the approval it asks for, or its current plan step. Within Recents, the order follows
activity, not attention:

- **Only conversation activity moves a session.** Recents uses the engine's last conversation timestamp, as does `dial -c`. With older engines Desktop preserves the previous position and age group until the message count changes.
- **Selecting a session never changes Recents.** A blank session shows under **New session**,
  below Recents, so opening or leaving it does not shift other rows.
- Titles and pins update in place.
- Sessions open in another Dial process stay out of Recents and the home screen’s Continue suggestions. Search by title or message to find one intentionally.

The sidebar filter searches titles; switch it to **Messages** to search saved conversations.

Right-click in the Sessions list to create a chat folder. Drag a chat onto the folder header or use
**Move to chat folder…** in the chat's menu. Filing a working chat does not interrupt its turn.

## Opening a session

Each running session has its own `dial rpc` engine (see `src-tauri/src/tabs.rs`):

- If the engine on screen is idle, the session opens in it (`resume`).
- If that engine is working, it keeps running in the background and a second engine opens the
  session. Clicking a running session returns to the engine that owns it rather than opening a copy.
  If the first engine unexpectedly reports that it is busy, Desktop tries once in a second
  engine in the original project, even if you switched projects while waiting.
- A background engine closes when its turn ends and nothing waits for you.
- A runtime install started in **Settings → Updates** can also finish in the background. Its
  result stays with the session that started it. Switching away discards any review you have not
  confirmed, and reconnecting waits until the install is done.
- Settings writes, engine restarts, and model/reasoning changes name the workspace, engine worker,
  and conversation they started from. Reopening the same conversation does not make a stale
  request valid. A Settings save confirms persistence separately from applying it or restarting.
  Model and reasoning changes made during a turn wait on that worker. A superseded queued choice
  is not reported as applied; confirmation comes from the matching engine reply.
- Stop, approval decisions, approval mode, and question responses also name the worker that
  showed them. Stop, approval decisions, approval mode, and answers wait for that engine's
  reply. Opening the same session on a replacement engine does not make an old action valid.
  A question must be acknowledged before it can be answered or skipped. Retrying an unacknowledged
  question keeps what you typed. The companion can answer single questions by choice or text.
- The window keeps draining replies for parked projects. A reserved Desktop app restart blocks
  new work in both selected and parked projects, including background Collab research.
  A queued Collab message waiting to reopen its saved chat stays queued until the reservation
  clears. Completed replies stay in the original chat; the hidden companion does not replay them
  when you return to the project.
- Opening a session held by another Dial process (a terminal or another window) shows **Attached chat** in the Terminal panel. It lets you follow the conversation and send input to its owner without creating a copy. Detaching closes that view, not the original session.
  Older engines could interpret `attach <id>` as a new prompt instead. Desktop now checks for support first; old conversations named exactly like that command are searchable but not suggested in Recents.
- `/dump` and `/trace` use the selected session's exact ID. Desktop will not launch a separate engine for a session-only command that the connected engine cannot serve.
- `/sessions <id-prefix>` opens a chat only if the prefix is unique across the whole project, not just the visible sidebar. If an older engine cannot confirm that, select the chat in the sidebar or update the engine.

While Desktop waits for the engine to open the session and replay its history, it shows the
saved conversation instead of a blank **Loading conversation…**:

1. **At once, from Desktop's copy.** Desktop keeps a copy of each conversation it has shown, in
   its private folder (`session-previews/` under the app's folder, owner-only on macOS and
   Linux). It needs no engine, so it works while Dial is still starting. Copies over 4 MB are
   not kept, each project keeps its 200 most recent, and deleting a session permanently removes
   its copy.
2. **If there is no local copy**, an engine that supports `session_messages` can read the
   saved conversation without opening it. A cache hit skips this extra request. Either preview
   stays visible at the remembered reading position until the engine supplies the live history.

The preview is read-only: the composer waits, and approvals, questions and the plan appear once
the session has opened. A session Desktop has never shown, opened with an older engine, still
shows **Loading conversation…** until it opens. The project's session list stays on screen while
switching between engines, until the engine now on screen returns a fresh list.

You can type while the engine starts. Press **Enter** or **Send** to queue the prompt for that conversation, and keep typing your next message. If startup fails or you switch away before it is ready, Desktop does not send the queued prompt to a different conversation.

## Investigating a recording

Attach a screen recording and choose **Investigate this recording** next to the media options.
Dial adds an editable investigation request to your draft. Add the symptom or expected behavior and
attach any logs or traces you want to compare, then send. The shortcut does not send anything,
change your media settings, or request changes to the project.

The request asks for a short timeline with source links, likely explanations, and a focused check.
When Dial prepares frames on send, the reply can link directly to those images. They are samples
at approximate seek times, not a continuous record. A model that receives video natively may not
have separate prepared frames to link. Missing dependencies, model support, or unaligned clocks
can limit what Dial can establish.

## Related

- [Browser agent and tabs](browser-agent.md)
- `/git` in a folder of repositories: `/git` uses the only nested repository, or lists them;
  choose one with `/git repo <folder>`. **Changes** offers to open a nested repository as the
  project.
- [Changelog](../CHANGELOG.md)
