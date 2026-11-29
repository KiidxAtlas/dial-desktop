<script setup lang="ts">
// What a finished turn did, in one card under it: the files it changed, how its verification
// calls ended, and the next steps (review, undo). The recorded receipts open beneath.
import { computed, ref } from "vue";
import { engine } from "../bridge";
import { checksLabel, turnSummary } from "../toolFolds";
import { turnFilesLabel, type Review } from "../turnReview";
import { changeRows, type GitStatusView } from "../workspaceGit";
import { ui } from "../ui";
import { showPanel } from "../workspace";
import CodeBlock from "./CodeBlock.vue";
import FileChips from "./FileChips.vue";
import Icon from "./Icon.vue";

const props = defineProps<{
  review: Review;
  root: string;
  /** Current git status; files it no longer lists are marked as no longer differing. */
  git?: GitStatusView | null;
  /** The conversation's last turn, which Undo can still take back. */
  undoable: boolean;
  /** Retained checkpoints can be offered (the engine is live and the turn list is loaded). */
  checkpoints: boolean;
}>();
const emit = defineEmits<{ evidence: [index: number, key: string]; checkpoint: [path: string] }>();

// Mount the receipts on first expansion, then keep nested disclosures in their current state.
const receiptsVisited = ref(false);
function onReceiptsToggle(event: Event) {
  if ((event.currentTarget as HTMLDetailsElement).open) receiptsVisited.value = true;
}

const summary = computed(() => turnSummary(props.review));
const checks = computed(() => checksLabel(summary.value));
/** A failed check colours the card; without any check it stays neutral rather than green. */
const tone = computed(() => (summary.value.failed ? "failed" : summary.value.passed && !summary.value.unknown ? "passed" : "plain"));
const relative = (path: string) => (path.startsWith(`${props.root}/`) ? path.slice(props.root.length + 1) : path);
/** The turn's files that git no longer reports as changed, matching the Changes panel. */
const settled = computed(() => {
  const git = props.git;
  if (!git) return new Set<string>();
  const rows = changeRows(summary.value.files, (file) => relative(file.path.replace(/\\/g, "/")), git.files, git.repo, git.nestedRepos ?? []);
  return new Set(rows.filter((row) => row.settled).map((row) => row.item.path));
});
const filesLabel = computed(() => turnFilesLabel(props.review, settled.value.size));

function reviewChanges() {
  ui.diffPath = null;
  showPanel("changes");
}
function workingTree(path: string) {
  ui.diffPath = path;
  showPanel("changes");
}
</script>

<template>
  <section class="turn-summary" :class="tone" aria-label="Turn summary">
    <div class="head">
      <span class="status" aria-hidden="true">
        <Icon v-if="tone === 'passed'" name="check" :size="12" />
        <span v-else class="dot" />
      </span>
      <!-- Beside the mark, so a line that wraps starts under the title; the counts and the check
           result wrap as one piece. -->
      <div class="what">
        <strong :title="review.tracking?.incomplete ?? (review.tracking ? 'Net changes to tracked workspace files' : 'Only tool receipts are available for this turn')">{{ filesLabel }}</strong>
        <span class="meta">
          <span v-if="summary.added" class="added">+{{ summary.added }}</span>
          <span v-if="summary.removed" class="removed">−{{ summary.removed }}</span>
          <span class="checks">{{ checks }}</span>
        </span>
        <span class="grow" />
        <button v-if="summary.files.length" class="btn btn-secondary" title="Open the Changes panel" @click="reviewChanges">Review changes</button>
        <button v-if="undoable" class="btn btn-secondary" title="Undo this turn: restore its files and remove it" @click="engine.undoTurn()">
          <Icon name="undo" :size="13" /> Undo turn
        </button>
      </div>
    </div>
    <FileChips v-if="summary.files.length" class="chips" :files="summary.files" :settled="settled" />
    <details class="receipts" @toggle="onReceiptsToggle">
      <summary>
        <Icon class="chevron" name="chevronRight" :size="12" />
        <span>Receipts</span>
      </summary>
      <template v-if="receiptsVisited">
      <section>
        <h4>Verification calls</h4>
        <p v-if="!review.checks.length">No explicit verification calls in this transcript.</p>
        <button v-for="call in review.checks" :key="call.tool.key" class="check-row" title="Show recorded output" @click="emit('evidence', call.index, call.tool.key)">
          <span class="check-target">{{ call.tool.target || call.tool.label }}</span>
          <span class="check-state" :class="call.tool.state">{{ call.tool.state === 'running' ? 'unknown' : call.tool.state }}</span>
          <Icon name="chevronRight" :size="12" />
        </button>
      </section>
      <section v-if="review.files.length">
        <h4>Files</h4>
        <details v-for="file in review.files" :key="file.path">
          <summary :title="file.path"><Icon class="chevron" name="chevronRight" :size="12" />{{ relative(file.path) }}</summary>
          <p v-if="!file.calls.length">No separate recorded patch for this file.</p>
          <div v-for="call in file.calls" :key="call.tool.key">
            <CodeBlock v-if="call.tool.output?.caption === 'diff' && call.tool.changedPaths.length === 1" caption="Recorded change · this turn" :text="call.tool.output.text" lang="diff" :max-height="280" />
            <p v-else>No separate recorded patch for this file.</p>
            <button class="btn btn-secondary" @click="emit('evidence', call.index, call.tool.key)">Show tool receipt · {{ call.tool.state }}</button>
          </div>
          <button v-if="checkpoints" class="btn btn-secondary" @click="emit('checkpoint', file.path)">Review retained checkpoint…</button>
          <button class="btn btn-secondary" @click="workingTree(file.path)">Compare current working tree</button>
        </details>
      </section>
      </template>
    </details>
  </section>
</template>

<style scoped>
.turn-summary {
  --tone: var(--text-faint);
  margin: 14px 0 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--glass-soft);
  color: var(--text-muted);
  font-size: var(--text-sm);
}
.turn-summary.passed { --tone: var(--success); }
.turn-summary.failed { --tone: var(--danger); }
.head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 8px 8px 12px;
}
.what {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  min-width: 0;
}
.status {
  display: grid;
  flex: none;
  place-items: center;
  width: 16px;
  height: 16px;
  /* Centred on the first line, which is as tall as the buttons whether or not they are on it. */
  margin-top: 6px;
  border-radius: 50%;
  color: var(--tone);
  background: color-mix(in srgb, var(--tone) 14%, transparent);
}
.dot { width: 6px; height: 6px; border-radius: 50%; background: var(--tone); }
.head strong { display: inline-flex; align-items: center; min-height: 28px; font-size: var(--text-ui); font-weight: 560; color: var(--text); }
.meta { display: inline-flex; flex: none; align-items: center; gap: 8px; min-height: 28px; white-space: nowrap; }
.added, .removed { font-family: var(--font-mono); font-size: var(--text-xs); font-variant-numeric: tabular-nums; }
.added { color: var(--success); }
.removed { color: var(--danger); }
.checks:not(:first-child)::before { content: "·"; margin-right: 8px; color: var(--text-faint); }
.failed .checks { color: var(--danger); }
.grow { flex: 1; }
.head .btn { height: 28px; }
.chips { padding: 0 12px 10px; }
.receipts { border-top: 1px solid var(--border); }
summary {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  cursor: pointer;
  list-style: none;
  overflow-wrap: anywhere;
}
summary::-webkit-details-marker { display: none; }
.receipts > summary { border-radius: 0 0 var(--radius-md) var(--radius-md); }
.receipts[open] > summary { border-radius: 0; }
summary:hover { background: var(--hover); color: var(--text); }
.chevron { flex: none; color: var(--text-faint); transition: transform 140ms var(--ease); }
details[open] > summary > .chevron { transform: rotate(90deg); }
.receipts section { min-width: 0; padding: 8px 12px; border-top: 1px solid var(--border); }
h4 { margin: 0 0 4px; font-size: inherit; font-weight: 600; }
p { margin: 4px 0; }
.check-row { display: flex; width: 100%; align-items: baseline; gap: 8px; padding: 5px 0; text-align: left; }
.check-row:hover { background: var(--hover); }
.check-target { flex: 1; min-width: 0; overflow-wrap: anywhere; font-family: var(--font-mono); }
.check-state.succeeded { color: var(--success); }
.check-state.failed { color: var(--danger); }
.receipts section summary { padding: 6px 0; font-family: var(--font-mono); }
.receipts section .btn { max-width: 100%; height: auto; min-height: 28px; margin: 4px 0; white-space: normal; }
.receipts section details > div { padding-inline-start: 14px; }
@media (prefers-reduced-motion: reduce) { .chevron { transition: none; } }
</style>
