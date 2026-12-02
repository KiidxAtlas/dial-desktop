<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { whenNearChatViewport } from '../chatScroll';
import { createMarkdownStream } from '../markdown';
import MarkdownPart from './MarkdownPart.vue';

/** `nested`: Markdown inside an interactive card, which does not mount cards of its own.
 * `defer`: show the source as plain text for now. An old answer far from the view is parsed,
 * highlighted and given its cards only once it comes near. */
const props = defineProps<{ text: string; workspaceRoot: string; streaming?: boolean; nested?: boolean; defer?: boolean }>();
// Keep visibility local: revealing an old answer must not rerender the entire timeline.
const drawn = ref(!props.defer || typeof IntersectionObserver === 'undefined');
const prose = ref<HTMLElement | null>(null);
let stopWatching: (() => void) | undefined;
function draw() {
  stopWatching?.();
  stopWatching = undefined;
  drawn.value = true;
}
onMounted(() => {
  if (drawn.value || !prose.value) return;
  const row = prose.value.parentElement;
  const viewport = row?.closest('.scroller');
  if (row && viewport) stopWatching = whenNearChatViewport(viewport, row, draw);
  else draw();
});
onBeforeUnmount(() => stopWatching?.());
watch(() => props.defer, (defer) => { if (!defer) draw(); });
const render = createMarkdownStream();
const parts = computed(() => {
  if (!drawn.value) return [];
  return render(props.text, props.streaming);
});
// Ordinary fragments contain only renderer-produced HTML, with no cards or assets to mount.
const interactive = (html: string) => /(?:class="reply-(?:app|diagram)"|<img [^>]*data-workspace-image=)/.test(html);
</script>

<template>
  <div ref="prose" class="prose">
    <p v-if="!drawn" class="markdown-source">{{ text }}</p>
    <template v-for="(html, index) in parts" v-else :key="index">
      <MarkdownPart v-if="interactive(html)" :html="html" :workspace-root="workspaceRoot" :nested="nested" />
      <div v-else class="markdown-part" v-html="html" />
    </template>
  </div>
</template>

<style scoped>
.markdown-source {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
