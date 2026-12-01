<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { engine, models, snapshot } from "../bridge";
import { isCurrentConversationModel, useConversationModelChoice } from "../conversationModelChoice";
import { readable } from "../engineTools";
import { discoverImageModels } from "../imageModelDiscovery";
import { imageModelLabel, type ImageRoute, type RoleModel } from "../imageModels";
import { buildPickerGroups, usableModels } from "../modelPicker";
import { assignListedRole } from "../roles";
import { typeSessionOnScreen } from "../savedTypes";
import type { OpenSnapshot } from "../types";
import { ui } from "../ui";

const props = defineProps<{ kind: 'chat' | 'image'; inventoryRevision?: number }>();
const image = computed(() => props.kind === 'image');
const name = computed(() => image.value ? 'image' : 'chat');
const live = computed(() => {
  const snap = snapshot.value;
  return snap?.connection.state === 'live' && snap.workspace ? snap as OpenSnapshot : null;
});
const chatSession = computed(() => {
  const snap = live.value;
  if (image.value || !snap?.sessionId || (ui.typeOpen && (ui.typeMode !== 'chat' || !typeSessionOnScreen()))) return null;
  return snap;
});
const { choose, changingEngine, settingUpEngineLabel } = useConversationModelChoice(() => mounted ? chatSession.value : null);
const imageRows = ref<RoleModel[]>([]);
const imageRoute = ref<ImageRoute | null>(null);
const query = ref('');
const selection = ref('');
const loading = ref(false);
const assigning = ref(false);
const error = ref('');
const busy = computed(() => assigning.value || changingEngine.value);
let mounted = false, loadVersion = 0;

async function load(refresh = false) {
  const snap = live.value;
  if (!snap) return;
  const id = ++loadVersion;
  loading.value = true;
  error.value = '';
  const stillHere = () => mounted && id === loadVersion && live.value?.workspace.root === snap.workspace.root && live.value.engineId === snap.engineId;
  try {
    if (image.value) {
      const result = await discoverImageModels(snap.workspace.root, refresh);
      if (stillHere() && image.value) {
        imageRows.value = result.rows;
        imageRoute.value = result.route;
        error.value = result.warning;
      }
    } else if (!await (refresh ? engine.refreshModels() : engine.discoverModels()) && stillHere() && !image.value) {
      error.value = 'Could not request chat model discovery.';
    }
  } catch (e) {
    if (stillHere()) error.value = readable(e);
  } finally {
    if (id === loadVersion) loading.value = false;
  }
}

onMounted(() => {
  mounted = true;
  watch([
    () => props.kind,
    () => live.value?.workspace.root,
    () => live.value?.engineId,
    () => props.inventoryRevision,
  ], ([kind, root, engineId], [oldKind, oldRoot, oldEngineId]) => {
    if (kind !== oldKind || root !== oldRoot || engineId !== oldEngineId) {
      ++loadVersion;
      loading.value = false;
      error.value = '';
      query.value = '';
      selection.value = '';
      imageRows.value = [];
      imageRoute.value = null;
    }
    // The parent refreshes the native chat list when a download or removal changes inventory.
    // The image list is a separate RPC; reread its cache on the same notification.
    if (root && (kind === 'image' || kind !== oldKind || root !== oldRoot || engineId !== oldEngineId)) void load();
  }, { immediate: true });
});
onBeforeUnmount(() => { mounted = false; ++loadVersion; });
watch(() => chatSession.value?.sessionId, () => { selection.value = ''; });

const key = (provider: string, id: string) => `${provider}\u0000${id}`;
const isCurrent = (row: (typeof models.value)[number]) => isCurrentConversationModel(row, chatSession.value?.model);
const chatModels = computed(() => usableModels(models.value, isCurrent));
const chatGroups = computed(() => buildPickerGroups(chatModels.value, {
  query: query.value, filter: 'all', inlineLimit: Infinity, isCurrent,
}));
const imageGroups = computed(() => {
  const words = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const groups = new Map<string, RoleModel[]>();
  for (const row of imageRows.value) {
    const provider = row.provider_label ?? row.provider;
    const text = `${row.label} ${row.model_id} ${row.provider} ${provider}`.toLowerCase();
    if (!words.every(word => text.includes(word))) continue;
    if (!groups.has(provider)) groups.set(provider, []);
    groups.get(provider)!.push(row);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
});
const groups = computed(() => image.value
  ? imageGroups.value.map(([title, rows]) => ({ title, choices: rows.map(row => ({ key: key(row.provider, row.model_id), label: imageModelLabel(row) })) }))
  : chatGroups.value.map(({ title, rows }) => ({ title, choices: rows.map(row => ({ key: key(row.provider, row.modelId), label: `${row.label} · ${row.provider}` })) })));
watch(groups, list => {
  if (!list.some(group => group.choices.some(row => row.key === selection.value))) selection.value = '';
});
const currentImage = computed(() => {
  const role = imageRoute.value?.role;
  if (!role) return '';
  return imageRows.value.find(row => key(row.provider, row.model_id) === key(role.provider, role.model))?.label || role.model;
});
const hasModels = computed(() => image.value ? imageRows.value.length > 0 : chatModels.value.length > 0);
const canSelect = computed(() => image.value ? !!live.value : !!chatSession.value);

async function useSelected() {
  if (!selection.value || !canSelect.value || busy.value || loading.value) return;
  if (!image.value) {
    const row = chatGroups.value.flatMap(group => group.rows).find(row => key(row.provider, row.modelId) === selection.value);
    if (row) await choose(row);
    return;
  }
  const row = imageGroups.value.flatMap(([, rows]) => rows).find(row => key(row.provider, row.model_id) === selection.value);
  const snap = live.value;
  if (!row || !snap) return;
  assigning.value = true;
  try {
    if (await assignListedRole('image', row, snap.workspace.root) &&
        mounted && image.value && live.value?.workspace.root === snap.workspace.root && live.value.engineId === snap.engineId) await load();
  } finally {
    assigning.value = false;
  }
}
</script>

<template>
  <section class="available-models" :aria-label="`Available ${name} models`">
    <div class="heading">
      <h3>Available {{ name }} models</h3>
      <button v-if="live" class="btn btn-secondary" type="button" :aria-label="`Refresh ${name} models`" :disabled="loading || busy" @click="load(true)">
        {{ loading ? 'Checking…' : 'Refresh' }}
      </button>
    </div>
    <p v-if="!live">Open a project with a connected Dial engine to discover and select {{ name }} models.</p>
    <template v-else>
      <p v-if="image">{{ currentImage ? `Image role: ${currentImage}` : 'No image role assigned. Choose a model to use it for image generation.' }}</p>
      <p v-else-if="!chatSession">Open a conversation to select its chat model.</p>
      <p v-else>{{ chatSession.model?.label ? `Current chat model: ${chatSession.model.label}. ` : '' }}{{ chatSession.turnRunning ? 'Your choice applies to the next turn.' : 'Your choice applies to this conversation only.' }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="loading" role="status">{{ image ? 'Checking the image model catalog…' : 'Requesting chat model discovery…' }}</p>
      <p v-else-if="!hasModels && !error">No {{ name }} models listed yet. Start a configured provider or download a model below, then click Refresh.</p>
      <template v-if="hasModels">
        <div class="controls">
          <input v-model="query" :aria-label="`Filter available ${name} models`" :placeholder="`Filter ${name} models…`" />
          <select v-model="selection" :aria-label="`Available ${name} model`" :disabled="!canSelect || loading || busy || !groups.length">
            <option value="" disabled>Choose a model…</option>
            <optgroup v-for="group in groups" :key="group.title" :label="group.title">
              <option v-for="row in group.choices" :key="row.key" :value="row.key">{{ row.label }}</option>
            </optgroup>
          </select>
          <button class="btn btn-secondary" type="button" :disabled="!selection || !canSelect || loading || busy" @click="useSelected">
            {{ settingUpEngineLabel ? `Setting up ${settingUpEngineLabel}…` : busy ? 'Applying…' : image ? 'Use for images' : 'Use in this chat' }}
          </button>
        </div>
        <p v-if="!groups.length">No available {{ name }} models match.</p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.available-models { display: grid; gap: 8px; margin: 12px 0 18px; }
.heading, .controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
h3, p { margin: 0; }
p { color: var(--text-muted); }
p[role='alert'] { color: var(--danger); }
input, select {
  min-width: 0;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 6px 9px;
  font: inherit;
}
input { flex: 1 1 140px; }
select { flex: 2 1 210px; }
</style>
