<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { OpenSnapshot, Session, TranscriptHit, Workspace } from "../types";
import { collabApi, engine, folders, hiddenSessions, snapshot } from "../bridge";
import { openCollabChat, startFreshCollab } from "../commands";
import { commandKey, shortcutLabel } from "../keysGuard";
import { useTranscriptSearch } from "../transcriptSearch";
import { hasQueuedFollowUp } from "../queue";
import RecentlyDeleted from "./RecentlyDeleted.vue";
import { engineUpdateAvailable, installEngine, needsEngineInstall, updateEngine, updates } from "../updates";
import { focusComposer, openMenu, ui } from "../ui";
import { clickKind, pickAfter } from "../picking";
import { changeChatFolders, copyText, fileChatsItem, finishRename, goToSession, nameChatFolderItem, sessionGroups, sessionItems, sessionStatus, startRename } from "../sessionActions";
import { isTypeSession } from "../savedTypes";
import { clearRecentProjects, forgetProject, loadRecentProjects, projectItems, recentProjects as recent } from "../projects";
import Icon from "./Icon.vue";
import Logo from "./Logo.vue";
import SidebarTypes from "./types/SidebarTypes.vue";
import SidebarIdentities from "./identities/SidebarIdentities.vue";
import type { SidebarView } from "../sidebarView";
import { deleteChatFolder, fileChats, toggleChatFolder, type ChatFolder } from "../chatFolders";

const props = defineProps<{ snap: SidebarView }>();

const live = computed(() => props.snap.connection.state === "live");
const openingId = computed(() => ui.opening?.root === props.snap.workspace.root ? ui.opening.id : null);
const collabAvailable = ref(false);
watch(() => props.snap.workspace.root, async (root, _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  collabAvailable.value = false;
  const status = await collabApi.status(root).catch(() => null);
  if (current) collabAvailable.value = status !== null;
}, { immediate: true });
const collabSelected = computed(() => !!props.snap.collabSessionId && props.snap.sessionId === props.snap.collabSessionId && !ui.settingsOpen && !ui.typeOpen);
function openCollabRow() { void openCollabChat(props.snap.workspace.root); }
function collabMenu() { if (props.snap.collabSessionId && live.value) void startFreshCollab(props.snap.workspace.root); }
const searchMessages = ref(false);
const { results, searching, searchError, canExpand, loadMore, searchTranscripts } = useTranscriptSearch(
  () => props.snap.workspace.root, () => ui.sessionFilter, computed(() => searchMessages.value && live.value), engine.searchTranscripts,
);
const visibleHits = computed(() => results.value?.hits.filter(hit => !isTypeSession(hit.session_id) && !hiddenSessions.has(hit.session_id)) ?? []);
/** The title filter's last row: search every message for the same words. */
async function searchAllMessages() {
  if (!live.value || !ui.sessionFilter.trim()) return;
  searchMessages.value = true;
  await nextTick();
  searchTranscripts();
}
/** A settings page from the project menu. */
function openSettings(page: "updates" | "health" | "usage") {
  menuOpen.value = false;
  ui.settingsTab = page;
  ui.settingsOpen = true;
}

async function openHit(hit: TranscriptHit) {
  const jump = { ...hit, root: props.snap.workspace.root };
  ui.settingsOpen = false;
  ui.transcriptJump = jump;
  const pending = ui.transcriptJump;
  if (hit.session_id !== props.snap.sessionId && !(await engine.resume(hit.session_id, jump.root))) {
    if (ui.transcriptJump === pending) ui.transcriptJump = null;
  }
}
/** Each session belongs to one group (Shift-click ranges follow the displayed order). */
// Streaming replaces the snapshot, but unchanged rows and workspace keep their identity.
const rows = computed(() => props.snap.sessions);
const project = computed(() => props.snap.workspace);
const groups = computed(() => sessionGroups({ sessions: rows.value, workspace: project.value, collabSessionId: props.snap.collabSessionId }, ui.sessionFilter));
const sessions = computed(() => groups.value.flatMap((g) => g.sessions));
/** ⌘1–9 numbers for the first nine rows, shown while ⌘ is held. */
const jumpNumber = computed(() => new Map(sessions.value.slice(0, 9).map((s, i) => [s.id, i + 1])));
const mac = navigator.platform.toLowerCase().includes("mac");
const mod = mac ? "⌘" : "Ctrl+";

// ⇧⌘F focuses search. Esc clears the query, returns from messages to sessions, then leaves.
const searchInput = ref<HTMLInputElement | null>(null);
watch(
  () => ui.focusSearch,
  async (request) => {
    if (!request) return;
    await nextTick();
    if (!searchInput.value || ui.focusSearch !== request) return;
    ui.focusSearch = 0;
    searchInput.value?.focus();
    searchInput.value?.select();
  },
  { immediate: true },
);
function onSearchKey(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  if (ui.sessionFilter) ui.sessionFilter = "";
  else if (searchMessages.value) searchMessages.value = false;
  else (event.target as HTMLInputElement).blur();
}

const status = computed(() => {
  const c = props.snap.connection;
  switch (c.state) {
    case "starting":
      return { tone: "warning", text: "Starting…", retry: false };
    case "live":
      return { tone: "success", text: c.engineVersion ? `dial ${c.engineVersion}` : "Connected", retry: false };
    case "preview":
      return { tone: "violet", text: "Design preview", retry: false };
    case "failed":
      // The error itself, and what to do about it, is in the one banner above the conversation;
      // the footer only names the state, without a second alarm colour.
      return {
        tone: "faint",
        text: c.problem === "missing" ? "No Dial engine" : c.problem === "incompatible" ? "Engine needs an update" : "Engine could not start",
        retry: true,
      };
    case "ended":
      return { tone: "faint", text: "Engine stopped", retry: true };
  }
  return { tone: "faint", text: "", retry: false };
});

// The project menu: recent projects and "Open folder…".
const projectMenu = ref<HTMLElement | null>(null);
const projectButton = ref<HTMLButtonElement | null>(null);
const menuOpen = ref(false);

async function toggleMenu() {
  menuOpen.value = !menuOpen.value;
  if (menuOpen.value) await loadRecentProjects();
}

function openFolder(root: string | null) {
  menuOpen.value = false;
  if (root) folders.open(root);
  else folders.choose();
}

/** Right-click (or "…") on a project: open it elsewhere, reveal it, copy its path, forget it. */
function projectMenuFor(event: MouseEvent, w: Workspace, current = false, anchor?: HTMLElement | null) {
  openMenu(event, projectItems(w, current), anchor);
}

function onOutside(event: MouseEvent) {
  if (projectMenu.value && !projectMenu.value.contains(event.target as Node)) menuOpen.value = false;
}
function onMenuKey(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || ui.menu || ui.paletteOpen || ui.shortcutsOpen || ui.modelPickerOpen) return;
  event.preventDefault();
  event.stopPropagation();
  menuOpen.value = false;
  projectButton.value?.focus({ preventScroll: true });
}
watch(menuOpen, (isOpen, _, cleanup) => {
  if (!isOpen) return;
  document.addEventListener("mousedown", onOutside);
  document.addEventListener("keydown", onMenuKey, true);
  cleanup(() => {
    document.removeEventListener("mousedown", onOutside);
    document.removeEventListener("keydown", onMenuKey, true);
  });
});

function newSession() {
  ui.settingsOpen = false;
  engine.newSession();
  focusComposer();
}

function newChatFolder(event: MouseEvent) {
  openMenu(event, [nameChatFolderItem(project.value.root)], event.type === 'click' ? event.currentTarget as HTMLElement : null, 'Chat folders');
}

function folderActions(event: MouseEvent, folder: ChatFolder) {
  const root = project.value.root;
  openMenu(event, [nameChatFolderItem(root), nameChatFolderItem(root, folder), {
    label: 'Remove folder (keep chats)', icon: 'trash', danger: true,
    run: () => changeChatFolders(() => deleteChatFolder(root, folder.id)),
  }], event.type === 'click' ? event.currentTarget as HTMLElement : null, folder.name);
}

function toggleFolder(folder: ChatFolder) {
  if (!ui.sessionFilter.trim()) changeChatFolders(() => toggleChatFolder(project.value.root, folder.id));
}

// Picking several sessions (see `picking.ts`); a plain click opens the session.
const anchor = ref<string | null>(null);

function pick(session: Session, kind: ReturnType<typeof clickKind>) {
  const ids = sessions.value.map((s) => s.id);
  const current = props.snap.sessions.find((s) => s.selected)?.id ?? null;
  const next = pickAfter({ picked: ui.picked, anchor: anchor.value }, ids, session.id, kind, current);
  ui.picked.clear();
  for (const pickedId of next.picked) ui.picked.add(pickedId);
  anchor.value = next.anchor;
  if (kind === "open") goToSession(session);
}

const pickedSessions = computed(() => sessions.value.filter((s) => ui.picked.has(s.id)));

// Use pointer capture for in-app moves, leaving the native file-drop bridge alone.
const draggingChats = ref(false);
const dropFolder = ref<string | null>(null);
let chatDrag: { pointer: number; x: number; y: number; root: string; ids: string[] } | null = null;
let suppressDragClick = false;

function startChatDrag(event: PointerEvent, session: Session) {
  if (!event.isPrimary || event.button !== 0 || event.pointerType === 'touch' || renamingHere(session.id) ||
      (event.target as Element).closest('button, input')) return;
  chatDrag = {
    pointer: event.pointerId, x: event.clientX, y: event.clientY, root: project.value.root,
    ids: ui.picked.has(session.id) ? pickedSessions.value.map(s => s.id) : [session.id],
  };
}

function folderAtPointer(event: PointerEvent) {
  const header = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-chat-folder]');
  return header && (event.currentTarget as HTMLElement).contains(header) ? header.dataset.chatFolder ?? null : null;
}

function trackChatDrag(event: PointerEvent) {
  if (!chatDrag || chatDrag.pointer !== event.pointerId) return;
  if (chatDrag.root !== project.value.root || !(event.buttons & 1)) return clearChatDrag();
  if (!draggingChats.value) {
    if (Math.hypot(event.clientX - chatDrag.x, event.clientY - chatDrag.y) < 5) return;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    draggingChats.value = true;
  }
  dropFolder.value = folderAtPointer(event);
}

function clearChatDrag(event?: PointerEvent) {
  if (event && chatDrag?.pointer !== event.pointerId) return;
  chatDrag = null;
  draggingChats.value = false;
  dropFolder.value = null;
}

function finishChatDrag(event: PointerEvent) {
  const drag = chatDrag;
  if (!drag || drag.pointer !== event.pointerId) return;
  const folderId = draggingChats.value ? folderAtPointer(event) : null;
  suppressDragClick = draggingChats.value;
  clearChatDrag();
  if (!folderId || drag.root !== project.value.root) return;
  const ids = drag.ids.filter(id => sessions.value.some(s => s.id === id));
  if (ids.length) changeChatFolders(() => fileChats(drag.root, ids, folderId));
}

function stopDragClick(event: MouseEvent) {
  if (!suppressDragClick || event.detail === 0) return;
  suppressDragClick = false;
  event.preventDefault();
  event.stopPropagation();
}

async function remove(list: { id: string; title: string }[]) {
  // Moving rows to Recently Deleted also removes them from the selection.
  if (await engine.deleteSessions(list)) {
    for (const s of list) ui.picked.delete(s.id);
  }
}

function menuFor(event: MouseEvent, s: Session, anchor?: HTMLElement | null) {
  // A right-click on one of several picked sessions acts on all of them.
  if (ui.picked.size > 1 && ui.picked.has(s.id)) {
    const list = pickedSessions.value;
    const pinned = list.every((p) => p.pinned);
    openMenu(event, [
      {
        label: pinned ? `Unpin ${list.length} sessions` : `Pin ${list.length} sessions`,
        icon: pinned ? "unpin" : "pin",
        run: () => list.forEach((p) => engine.pinSession(p.id, !pinned)),
      },
      fileChatsItem(project.value.root, list),
      { divider: true },
      { label: `Move ${list.length} sessions to Recently Deleted`, icon: "trash", danger: true, hint: shortcutLabel("⌫", mac), run: () => remove(list) },
    ]);
    return;
  }
  // The session menu reads the whole conversation (export, compact…), which the sidebar is not handed.
  openMenu(event, sessionItems(snapshot.value as OpenSnapshot, s, "sidebar"), anchor);
}

// Editing a session's name in its row.
const renameInput = ref<HTMLInputElement[]>([]);
watch(
  () => ui.renaming,
  async (now) => {
    if (now?.place !== "sidebar") return;
    await nextTick();
    const input = renameInput.value[0];
    input?.focus();
    input?.select();
  },
);
function onRenameKey(event: KeyboardEvent, s: Session) {
  if (event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    finishRename(s.id, s.title, (event.target as HTMLInputElement).value);
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    ui.renaming = null;
  }
}
const renamingHere = (id: string) => ui.renaming?.id === id && ui.renaming.place === "sidebar";

// Bulk actions apply only to rows still visible in the current list, never hidden matches.
watch([sessions, searchMessages], ([list, messages]) => {
  if (!ui.picked.size && !anchor.value) return;
  const visible = new Set(messages ? [] : list.map(s => s.id));
  for (const id of ui.picked) if (!visible.has(id)) ui.picked.delete(id);
  if (anchor.value && !visible.has(anchor.value)) anchor.value = null;
}, { immediate: true });

function onKey(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  const typing = target?.closest("input, textarea, select, [contenteditable]");
  if (typing || event.defaultPrevented || event.isComposing) return;
  if (ui.picked.size && (event.key === "Delete" || event.key === "Backspace") && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    remove(pickedSessions.value);
  } else if (commandKey(event, mac) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "a") {
    event.preventDefault();
    for (const s of sessions.value) ui.picked.add(s.id);
  }
}
</script>

<template>
  <aside class="sidebar" :class="{ 'dragging-chats': draggingChats }"
    @pointerdown.capture="suppressDragClick = false" @pointermove="trackChatDrag" @pointerup="finishChatDrag"
    @pointercancel="clearChatDrag" @lostpointercapture="clearChatDrag" @pointerleave="draggingChats || clearChatDrag($event)"
    @click.capture="stopDragClick"
  >
    <div class="brand" data-tauri-drag-region>
      <Logo :size="18" />
      <span class="word" data-tauri-drag-region>Dial</span>
      <button class="collapse" :title="`Hide sidebar (${mod}B)`" aria-label="Hide sidebar" @click="ui.sidebarOpen = false">
        <Icon name="panelLeft" :size="16" />
      </button>
    </div>

    <nav class="actions">
      <button class="item new" :disabled="!live" :title="`Start a fresh session (${mod}N)`" @click="newSession">
        <span class="plus"><Icon name="plus" :size="13" /></span>
        New session
      </button>
      <button class="item" title="Organize this project’s chats into folders" @click="newChatFolder" @contextmenu="newChatFolder">
        <Icon name="folder" :size="16" /> New chat folder
      </button>
      <form class="item search" @submit.prevent="searchAllMessages">
        <Icon name="search" :size="16" />
        <input ref="searchInput" v-model="ui.sessionFilter" :placeholder="searchMessages ? 'Search messages' : 'Search'" :aria-label="searchMessages ? 'Search messages' : 'Search sessions'" spellcheck="false" @keydown="onSearchKey" />
        <!-- Typing filters titles; the list's last row offers every message. In message mode this
             chip says so and takes you back. -->
        <button
          v-if="searchMessages"
          type="button" class="scope" aria-pressed="true"
          title="Searching every message in this project; click to search titles"
          @click="searchMessages = false"
        >Messages <Icon name="cross" :size="10" /></button>
      </form>
    </nav>

    <div class="sidebar-content">
    <nav v-if="searchMessages" class="list" aria-label="Transcript search results">
      <p v-if="!live" class="empty">Message search needs the Dial engine running.</p>
      <p v-else-if="!ui.sessionFilter.trim()" class="empty">Type to search every message in this project.</p>
      <p v-else-if="!results && !searchError" class="empty" role="status">Searching messages…</p>
      <p v-if="searchError" class="empty" role="alert">{{ searchError }}</p>
      <template v-if="results">
        <p v-if="!visibleHits.length" class="empty" role="status">{{ results.has_more ? 'No visible messages in these results.' : `No messages match “${ui.sessionFilter.trim()}”.` }}</p>
        <button v-for="(hit, index) in visibleHits" :key="`${hit.session_id}:${hit.entry_id}:${index}`" class="hit" @click="openHit(hit)">
          <strong class="truncate">{{ hit.title || 'Untitled session' }}</strong>
          <span>{{ hit.snippet }}</span>
        </button>
        <button v-if="canExpand" class="btn btn-secondary" :disabled="searching" @click="loadMore">{{ searching ? 'Loading more…' : 'Show more matches' }}</button>
        <p v-else-if="results.has_more" class="empty">Search is limited to the first 1,000 matches. Refine your search for more specific results.</p>
      </template>
    </nav>
    <nav v-else class="list" aria-label="Sessions" @keydown="onKey" @contextmenu="newChatFolder">
      <button v-if="collabAvailable" type="button" class="session collab-session" :class="{ selected: collabSelected }"
        :aria-current="collabSelected ? 'true' : undefined" :disabled="!live" title="This project's Collab chat · right-click to start fresh"
        @click="openCollabRow" @contextmenu.prevent.stop="collabMenu">
        <Icon name="chat" :size="15" /> Collab chat
      </button>
      <p v-if="!groups.length" class="empty">
        {{ snap.sessions.length ? "No sessions match." : "Your sessions appear here." }}
      </p>
      <template v-for="group in groups" :key="group.folder ? `folder:${group.folder.id}` : group.name">
        <div v-if="group.folder" class="label folder-header" :data-chat-folder="group.folder.id"
          :class="{ 'drop-folder': dropFolder === group.folder.id }" @contextmenu="folderActions($event, group.folder)">
          <button class="folder-toggle" :aria-expanded="!!ui.sessionFilter.trim() || !group.folder.collapsed" :disabled="!!ui.sessionFilter.trim()" @click="toggleFolder(group.folder)">
            <Icon :name="!ui.sessionFilter.trim() && group.folder.collapsed ? 'chevronRight' : 'chevronDown'" :size="12" />
            <Icon name="folder" :size="14" /> <span class="truncate">{{ group.name }}</span>
          </button>
          <button class="row-btn" :aria-label="`Actions for ${group.name}`" @click="folderActions($event, group.folder)"><Icon name="more" :size="14" /></button>
        </div>
        <div v-else class="label">{{ group.name }}</div>
        <div
          v-for="s in group.sessions"
          :key="s.id"
          class="session"
          :class="{
            selected: s.selected && !ui.settingsOpen && !ui.typeOpen,
            filed: !!group.folder,
            opening: openingId === s.id,
            picked: ui.picked.has(s.id),
            editing: renamingHere(s.id),
            busy: s.running || s.waiting,
            waiting: s.waiting,
          }"
          role="button"
          tabindex="0"
          :aria-pressed="ui.picked.has(s.id)"
          :aria-busy="openingId === s.id || undefined"
          :title="`${s.title}\n${sessionStatus(s, snap) || s.meta}`"
          @pointerdown="startChatDrag($event, s)"
          @click="renamingHere(s.id) || pick(s, clickKind($event))"
          @dblclick="startRename(s.id, 'sidebar')"
          @contextmenu="menuFor($event, s)"
          @keydown.self.enter.prevent="pick(s, 'open')"
          @keydown.self.f2.prevent="startRename(s.id, 'sidebar')"
          @keydown.self.space.prevent="pick(s, 'toggle')"
        >
          <input
            v-if="renamingHere(s.id)"
            ref="renameInput"
            class="rename"
            :value="s.title"
            spellcheck="false"
            aria-label="Session name"
            @keydown="onRenameKey($event, s)"
            @blur="finishRename(s.id, s.title, ($event.target as HTMLInputElement).value)"
          />
          <template v-else>
            <span class="name">
              <span class="truncate">{{ s.title }}</span>
              <span v-if="s.running || s.waiting" class="doing truncate">{{ sessionStatus(s, snap) }}</span>
            </span>
            <small v-if="hasQueuedFollowUp(snap.workspace.root, s.id)" title="Follow-up queued for this session">Queued</small>
            <kbd v-if="ui.jumpHints && jumpNumber.has(s.id)" class="jump-hint">{{ mod }}{{ jumpNumber.get(s.id) }}</kbd>
            <i v-if="s.waiting" class="activity waiting" />
            <i v-else-if="s.running" class="activity running" />
            <button
              class="row-btn"
              title="More"
              aria-label="More actions"
              @click.stop="menuFor($event, s, $event.currentTarget as HTMLElement)"
            >
              <Icon name="more" :size="14" />
            </button>
          </template>
        </div>
      </template>
      <button v-if="ui.sessionFilter.trim() && live" class="search-all" @click="searchAllMessages">
        <Icon name="search" :size="13" />
        <span class="truncate">Search all messages for “{{ ui.sessionFilter.trim() }}”</span>
      </button>
    </nav>

    <SidebarIdentities />

    <SidebarTypes />
    </div>

    <Transition name="pop">
      <div v-if="ui.picked.size" class="picking">
        <span>{{ ui.picked.size }} selected</span>
        <button class="pick-action danger" :title="`Move selected to Recently Deleted (${shortcutLabel('⌫', mac)})`" @click="remove(pickedSessions)">
          <Icon name="trash" :size="13" /> Delete
        </button>
        <button class="pick-action" title="Clear the selection (Esc)" @click="ui.picked.clear()">Cancel</button>
      </div>
    </Transition>

    <RecentlyDeleted :root="snap.workspace.root" />

    <button
      class="item settings-btn"
      :class="{ on: ui.settingsOpen }"
      :title="`Settings (${mod},)`"
      @click="ui.settingsOpen = !ui.settingsOpen"
    >
      <Icon name="gear" :size="16" />
      Settings
    </button>

    <div ref="projectMenu" class="project">
      <Transition name="pop">
        <div v-if="menuOpen" class="menu">
          <div class="menu-head">
            <span class="menu-path mono truncate" :title="snap.workspace.root">{{ snap.workspace.display }}</span>
            <button class="head-btn" title="Project actions" aria-label="Project actions" @click.stop="projectMenuFor($event, snap.workspace, true, $event.currentTarget as HTMLElement)">
              <Icon name="more" :size="13" />
            </button>
          </div>
          <template v-if="recent.length">
            <div class="menu-label">
              <span>Recent</span>
              <button class="clear" title="Remove every project from this list (folders stay on disk)" @click.stop="clearRecentProjects()">Clear</button>
            </div>
            <div v-for="w in recent" :key="w.root" class="menu-item" @contextmenu="projectMenuFor($event, w)">
              <button class="menu-row" :title="`${w.root}\nRight-click for more`" @click="openFolder(w.root)">
                <Icon name="folder" :size="14" />
                <span class="truncate">{{ w.name }}</span>
              </button>
              <button class="forget" :aria-label="`Remove ${w.name} from recent projects`" :title="`Remove from this list (the folder stays on disk)`" @click.stop="forgetProject(w.root)">
                <Icon name="cross" :size="12" />
              </button>
            </div>
          </template>
          <div class="menu-divider" />
          <button class="menu-row" @click="openFolder(null)">
            <Icon name="plus" :size="14" /> <span>Open folder…</span>
          </button>
          <button class="menu-row" @click="menuOpen = false; folders.choose(true)">
            <Icon name="external" :size="14" /> <span>Open folder in new window…</span>
          </button>
          <div class="menu-divider" />
          <button v-if="updates.app || engineUpdateAvailable()" class="menu-row" @click="openSettings('updates')">
            <Icon name="download" :size="14" /> <span>Update available</span>
          </button>
          <button v-if="snap.workspace" class="menu-row" @click="openSettings('usage')">
            <Icon name="activity" :size="14" /> <span>Usage & stats</span>
          </button>
          <button class="menu-row" @click="openSettings('health')">
            <Icon name="shield" :size="14" /> <span>Health & setup</span>
          </button>
        </div>
      </Transition>
      <button ref="projectButton" class="project-btn" :aria-expanded="menuOpen" :title="`${snap.workspace.root} · switch project`" @click="toggleMenu">
        <span class="avatar">{{ snap.workspace.name.slice(0, 1).toUpperCase() }}</span>
        <span class="project-text">
          <span class="truncate name">{{ snap.workspace.name }}</span>
          <span class="truncate state" :class="status.tone" :title="status.text"><i />{{ status.text }}</span>
        </span>
        <Icon class="project-chevron" name="chevronDown" :size="13" />
      </button>
      <!-- With the conversation showing, its banner carries the engine error and its buttons;
           here they are only offered while settings cover that banner. -->
      <template v-if="ui.settingsOpen">
        <button
          v-if="snap.connection.state === 'failed' && needsEngineInstall(snap.connection.problem)"
          class="btn btn-primary retry"
          :disabled="!!updates.engineBusy || updates.appPhase !== 'idle'"
          @click="installEngine()"
        >
          <Icon name="download" :size="13" /> {{ updates.engineBusy ? "Installing…" : "Install Dial engine" }}
        </button>
        <button
          v-else-if="snap.connection.state === 'failed' && snap.connection.problem === 'incompatible'"
          class="btn btn-primary retry"
          :disabled="!!updates.engineBusy || updates.appPhase !== 'idle'"
          @click="updateEngine()"
        >
          <Icon name="download" :size="13" /> {{ updates.engineBusy ? "Updating…" : "Update Dial engine" }}
        </button>
        <button v-if="snap.connection.state === 'failed' && snap.connection.problem === 'other'" class="btn btn-secondary retry" @click="copyText(snap.connection.state === 'failed' ? snap.connection.error : '', 'Error copied')">
          <Icon name="copy" :size="13" /> Copy error
        </button>
        <button v-if="status.retry" class="btn btn-secondary retry" @click="engine.reconnect()">
          <Icon name="refresh" :size="13" /> Reconnect
        </button>
      </template>
      <button
        v-if="snap.connection.state === 'live' && !(snap.model?.modelId || snap.connection.model)"
        class="btn btn-secondary retry"
        @click="ui.settingsTab = 'providers'; ui.settingsOpen = true"
      >Set up a provider</button>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  width: var(--sidebar-width);
  flex: none;
  display: flex;
  flex-direction: column;
  padding: 8px 8px 10px;
  background: var(--sidebar);
  border-right: 1px solid var(--border);
}
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 10px;
}
.mac:not(.fullscreen) .brand {
  /* Room for the window buttons, which sit over the content; full screen has none. */
  margin-top: 26px;
}
.collapse {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin: 0 -4px 0 auto;
  border-radius: var(--radius-sm);
  color: var(--text-faint);
  opacity: 0.55;
  transition:
    opacity 120ms var(--ease),
    background 120ms var(--ease);
}
.sidebar:hover .collapse,
.collapse:focus-visible {
  opacity: 1;
}
.collapse:hover {
  background: var(--hover);
  color: var(--text);
}
.word {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.actions {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 10px 0 14px;
}
.item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 34px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  font-size: var(--text-ui);
  color: var(--text-muted);
  text-align: left;
  transition:
    background 120ms var(--ease),
    color 120ms var(--ease);
}
.item:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}
.item:disabled {
  opacity: 0.45;
}
.plus {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  /* Optically centred on the 16px row icons, so every label starts on one line. */
  margin: 0 -2px;
  border-radius: 50%;
  background: var(--accent);
  color: var(--on-accent);
  transition: transform 160ms var(--ease), background 120ms var(--ease);
}
.new {
  color: var(--text);
}
.new:hover:not(:disabled) .plus {
  background: var(--accent-hover);
  transform: rotate(90deg);
}
.search {
  margin: 4px 0;
  padding-right: 5px;
  background: var(--hover);
  box-shadow: inset 0 0 0 1px var(--border);
  cursor: text;
}
.item.search:hover {
  background: var(--hover);
}
.search:focus-within {
  box-shadow: inset 0 0 0 1px var(--focus-border);
  color: var(--text);
}
.search input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: none;
  color: var(--text);
  font: inherit;
}
.search input::placeholder {
  color: var(--text-muted);
}
.search:focus-within input::placeholder {
  color: var(--text-faint);
}
.scope {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: var(--text-xs);
  color: var(--text-faint);
  box-shadow: inset 0 0 0 1px var(--border);
  transition: color 120ms var(--ease), background 120ms var(--ease);
}
.scope:hover {
  color: var(--text);
  background: var(--hover);
}
.scope[aria-pressed="true"] {
  color: var(--accent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent);
}
.label {
  padding: 0 10px 6px;
  font-size: var(--text-xs);
  color: var(--text-faint);
}
.list .label {
  padding-top: 4px;
}
.list .label ~ .label {
  margin-top: 12px;
}
.folder-header { display: flex; align-items: center; gap: 4px; padding: 0 4px; }
.folder-header.drop-folder {
  border-radius: var(--radius-sm);
  color: var(--text);
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  box-shadow: inset 0 0 0 1px var(--accent);
}
.dragging-chats, .dragging-chats :is(.session, .folder-header, .folder-header button) { cursor: grabbing; }
.folder-toggle { display: flex; align-items: center; gap: 5px; flex: 1; min-width: 0; text-align: left; padding: 4px 2px; border-radius: var(--radius-sm); }
.folder-toggle:not(:disabled):hover, .folder-toggle:focus-visible { background: var(--hover); color: var(--text); }
.folder-toggle svg { flex: none; }
.folder-header .row-btn { opacity: 1; position: static; pointer-events: auto; transform: none; flex: none; }
.session.filed { margin-left: 12px; }
.rename {
  flex: 1;
  min-width: 0;
  height: 24px;
  margin: 0 -6px;
  padding: 0 6px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  outline: none;
  background: var(--bg);
  color: var(--text);
  font: inherit;
}
.sidebar-content { display: contents; }
/* In a short window the optional sections scroll with the sessions instead of squeezing them. */
@media (max-height: 520px) {
  .sidebar-content {
    display: block;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }
  .sidebar-content .list { overflow: visible; }
  .sidebar-content > :deep(section > .rows) { max-height: none; overflow: visible; }
  .sidebar .actions { margin-bottom: 6px; }
}
.list {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
/* More sessions below fade out instead of being cut mid-row. The strip is also the list's end
   space, so at the end of the list it covers nothing. */
.list::after {
  content: "";
  position: sticky;
  bottom: 0;
  flex: none;
  height: 14px;
  background: linear-gradient(transparent, var(--sidebar));
  pointer-events: none;
}
.empty {
  margin: 4px 10px;
  font-size: var(--text-sm);
  color: var(--text-faint);
}
.session {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  font-size: var(--text-ui);
  color: var(--text-muted);
  cursor: default;
  transition:
    background 120ms var(--ease),
    color 120ms var(--ease);
}
.session:not(.editing) { user-select: none; }
.collab-session:disabled { opacity: .5; }
/* A session at work or waiting gets a second line saying which, so the list reads as a board. */
.session.busy {
  height: 46px;
}
.session .name {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.session .doing {
  font-size: var(--text-xs);
  color: var(--text-faint);
}
.session.waiting .doing {
  color: var(--warning);
}
.session:hover,
.session:focus-visible {
  background: var(--hover);
  color: var(--text);
}
.session:focus-visible {
  outline-offset: -2px;
}
.session.selected {
  background: var(--active);
  color: var(--text);
}
/* Keep the visible session selected while showing which one is still opening. */
.session.opening {
  box-shadow: inset 2px 0 0 var(--accent);
  animation: pulse 1.2s ease-in-out infinite;
}
@media (prefers-reduced-motion: reduce) {
  .session.opening { animation: none; }
}
.session.picked {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  color: var(--text);
  box-shadow: inset 2px 0 0 var(--accent);
}
.picking {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 6px 0 0;
  padding: 6px 6px 6px 10px;
  border-radius: var(--radius-md);
  background: var(--surface);
  font-size: var(--text-xs);
  color: var(--text-muted);
}
.picking span {
  flex: 1;
}
.pick-action {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: var(--text-xs);
  color: var(--text-muted);
}
.pick-action:hover {
  background: var(--hover);
  color: var(--text);
}
.pick-action.danger {
  color: var(--danger);
}
.pick-action.danger:hover {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
}
.settings-btn {
  flex: none;
  margin: 6px 0 2px;
}
.settings-btn.on {
  background: var(--active);
  color: var(--text);
}
.jump-hint {
  flex: none;
  margin-left: auto;
  padding: 0 5px;
  border: 1px solid var(--border-strong);
  border-radius: 4px;
  font: 500 10px/16px var(--font-mono);
  color: var(--text-muted);
  background: var(--raised);
  animation: hint-in 120ms var(--ease);
}
@keyframes hint-in {
  from { opacity: 0; transform: scale(0.9); }
}
.activity {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}
.activity.running {
  background: var(--accent);
  animation: pulse 1.2s ease-in-out infinite;
}
.activity.waiting {
  background: var(--warning);
}
/* The "…" button floats over the end of the row instead of taking room from it, so hovering a
   row never re-truncates its title; the title fades out under the button instead. */
.row-btn {
  position: absolute;
  top: 50%;
  right: 5px;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--radius-sm);
  color: var(--text-faint);
  opacity: 0;
  pointer-events: none;
  transform: translateY(-50%);
  transition: opacity 120ms var(--ease), background 120ms var(--ease), color 120ms var(--ease);
}
.session:hover .row-btn,
.session:focus-within .row-btn {
  opacity: 1;
  pointer-events: auto;
}
.session:hover .truncate,
.session:focus-within .truncate {
  -webkit-mask-image: linear-gradient(to left, transparent 0, transparent 22px, #000 40px);
  mask-image: linear-gradient(to left, transparent 0, transparent 22px, #000 40px);
}
/* Status marks sit where the button appears; the button replaces them while it shows. */
.session:is(:hover, :focus-within) :is(small, .activity, .jump-hint) {
  visibility: hidden;
}
.row-btn:hover {
  background: var(--hover);
  color: var(--text);
}
.project {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.project-btn {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 6px 8px;
  border-radius: var(--radius-md);
  text-align: left;
  color: var(--text-faint);
  transition: background 120ms var(--ease);
}
.project-btn:hover {
  background: var(--hover);
}
/* The menu opens above the button: point there, and back down while it is open. */
.project-chevron {
  flex: none;
  transform: rotate(180deg);
  transition: transform 160ms var(--ease);
}
.project-btn[aria-expanded="true"] .project-chevron {
  transform: none;
}
.avatar {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 50%;
  background: var(--raised);
  color: var(--text);
  font-size: var(--text-base);
  font-weight: 600;
}
.project-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.3;
}
.name {
  font-size: var(--text-ui);
  font-weight: 500;
  color: var(--text);
}
.state {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-xs);
  --tone: var(--text-faint);
}
.state i {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--tone);
}
.state.success {
  --tone: var(--success);
}
.state.warning {
  --tone: var(--warning);
}
.state.warning i {
  animation: pulse 1.4s ease-in-out infinite;
}
.state.danger {
  --tone: var(--danger);
  color: var(--danger);
}
.state.violet {
  --tone: var(--violet);
}
.retry {
  width: 100%;
}
.fail-text {
  margin: 0;
  padding: 0 4px;
  max-height: 6.5em;
  overflow-y: auto;
  font-size: var(--text-xs);
  color: var(--danger);
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
.menu {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + var(--pop-gap));
  z-index: 30;
  padding: 6px;
  border-radius: var(--radius-md);
  background: var(--raised);
  box-shadow: var(--shadow-pop);
}
.menu-head {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 3px 6px 8px;
}
.menu-path {
  flex: 1;
  min-width: 0;
  font-size: var(--text-xs);
  color: var(--text-faint);
}
.head-btn {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: var(--radius-sm);
  color: var(--text-faint);
}
.head-btn:hover {
  background: var(--hover);
  color: var(--text);
}
.menu-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px 4px;
  font-size: var(--text-xs);
  color: var(--text-faint);
}
.menu-label .clear {
  padding: 1px 6px;
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  color: var(--text-faint);
}
.menu-label .clear:hover {
  background: var(--hover);
  color: var(--text);
}
.menu-divider {
  height: 1px;
  margin: 4px 6px;
  background: var(--border);
}
.menu-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  text-align: left;
  font-size: var(--text-base);
  color: var(--text-muted);
}
.menu-row:hover {
  background: var(--hover);
  color: var(--text);
}
.menu-item {
  position: relative;
}
.menu-item .menu-row {
  padding-right: 32px;
}
.forget {
  position: absolute;
  top: 50%;
  right: 5px;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: var(--radius-sm);
  color: var(--text-faint);
  opacity: 0;
  transform: translateY(-50%);
  transition: opacity 120ms var(--ease), background 120ms var(--ease), color 120ms var(--ease);
}
.menu-item:hover .forget,
.forget:focus-visible {
  opacity: 1;
}
.forget:hover {
  background: color-mix(in srgb, var(--danger) 14%, transparent);
  color: var(--danger);
}
.pop-enter-active,
.pop-leave-active {
  transition:
    opacity 140ms var(--ease),
    transform 140ms var(--ease);
}
.pop-enter-from,
.pop-leave-to {
  opacity: 0;
  transform: translateY(4px);
}
.hit { display: grid; gap: 4px; width: 100%; padding: 8px; text-align: left; border-radius: var(--radius-sm); }
.hit:hover { background: var(--hover); }
.hit span { color: var(--text-faint); overflow-wrap: anywhere; }
.search-all {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  margin-top: 6px;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  font-size: var(--text-sm);
  text-align: left;
}
.search-all:hover { background: var(--hover); color: var(--text); }
</style>
