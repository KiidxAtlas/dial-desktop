<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { highlighterVersion, renderMarkdownParts } from '../markdown';
import MarkdownPart from './MarkdownPart.vue';

/** `nested`: Markdown inside an interactive card, which does not mount cards of its own.
 * `defer`: show the source as plain text for now. An old answer far from the view is parsed,
 * highlighted and given its cards only once it comes near. */
const props = defineProps<{ text: string; workspaceRoot: string; streaming?: boolean; nested?: boolean; defer?: boolean }>();
// Once drawn it stays drawn, so a rendered answer never falls back to its source.
const drawn = ref(!props.defer);
watch(() => props.defer, (defer) => { if (!defer) drawn.value = true; });
const parts = computed(() => {
  if (!drawn.value) return [];
  void highlighterVersion.value;
  return renderMarkdownParts(props.text, props.streaming);
});
// Ordinary fragments contain only renderer-produced HTML, with no cards or assets to mount.
const interactive = (html: string) => /(?:class="reply-(?:app|diagram)"|<img [^>]*data-workspace-image=)/.test(html);
</script>

<template>
  <div class="prose">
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
