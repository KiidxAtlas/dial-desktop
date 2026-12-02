import '../styles.css';
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { createApp } from 'vue';
import Widget from './Widget.vue';
import { idle, type Transport, type View } from './widgetTransport';

import { appearancePreference, resolveTheme, systemThemeQuery } from '../appearancePrefs';

const darkQuery = systemThemeQuery();
let theme = appearancePreference.read().theme;
function applyTheme() {
  document.documentElement.dataset.theme = resolveTheme(theme, darkQuery?.matches ?? true);
}
applyTheme();
window.addEventListener('storage', (event) => {
  if (event.key !== null && event.key !== appearancePreference.key) return;
  theme = appearancePreference.read().theme;
  applyTheme();
});
darkQuery?.addEventListener('change', applyTheme);

const native: Transport = {
  subscribe: async (update) => {
    const updates = new Channel<View>(update);
    await invoke('collab_widget_subscribe', { updates });
    return () => { updates.onmessage = () => {}; };
  },
  send: (generation, text, images) => invoke('collab_widget_send', { generation, text, images: images?.length ? images : null }),
  expand: (generation, expanded) => invoke('collab_widget_expand', { generation, expanded }),
  drag: (generation) => invoke('collab_widget_drag', { generation }),
  abort: (generation) => invoke('collab_widget_abort', { generation }),
  approve: (generation, approvalId, decision) => invoke('collab_widget_approve', { generation, approvalId, decision }),
  answer: (generation, questionId, choice, text) => invoke('collab_widget_answer', { generation, questionId, choice, text }),
  autonomy: (generation, enabled) => invoke('collab_widget_autonomy', { generation, enabled }),
  research: (generation, topic) => invoke('collab_widget_research', { generation, topic: topic?.trim() || null }),
  open: (generation) => invoke('collab_widget_open', { generation }),
  close: (generation) => invoke('collab_widget_close', { generation }),
  voice: (generation) => invoke('collab_widget_voice', { generation }),
  models: (generation) => invoke('collab_widget_models', { generation }),
  chooseModel: (generation, provider, modelId) => invoke('collab_widget_choose_model', { generation, provider, modelId }),
  prefs: (generation, speakReplies) => invoke('collab_widget_prefs', { generation, speakReplies }),
  image: (generation, uri) => invoke('collab_widget_image', { generation, uri }),
  openUrl: (generation, url) => invoke('collab_widget_open_url', { generation, url }),
  capture: (generation, mode) => invoke('collab_widget_capture', { generation, mode }),
  cancelCapture: (generation) => invoke('collab_widget_cancel_capture', { generation }),
};

// Browser-only dev preview. It never invokes Desktop or sends a real message; it plays a
// scripted turn (thinking, a tool, an approval, streamed text) so every state can be checked.
function preview(): Transport {
  let update: (view: View) => void = () => {};
  let view: View = {
    revision: 1, generation: 1, expanded: true, live: idle, project: 'dial', model: null, speakReplies: false,
    reply: [1, 'Hey! What are we working on?'],
  };
  const timers: number[] = [];
  function publish(patch: Partial<View>) {
    view = { ...view, ...patch, revision: view.revision + 1 };
    update(view);
  }
  function later(ms: number, step: () => void) { timers.push(window.setTimeout(step, ms)); }
  function stopAll() { timers.splice(0).forEach((id) => window.clearTimeout(id)); }
  let pendingAnswer = '';
  function stream(answer: string) {
    const words = answer.split(' ');
    words.forEach((_, i) => later(120 * (i + 1), () => publish({ live: { ...idle, working: true, activity: 'Writing…', partial: words.slice(0, i + 1).join(' ') } })));
    later(120 * (words.length + 2), () => {
      publish({ live: { ...idle, image: 'preview-source' }, reply: [view.revision + 1, answer] });
      research();
    });
  }
  // Like the host: the read-only worker takes the next queued task unless held, in the
  // background, and the finding comes back as a proposal rather than a change.
  function research() {
    const mind = view.mind;
    const next = mind?.tasks.find((task) => task.state === 'queued');
    if (!mind || mind.held || !next || mind.stepsLeft <= 0 || mind.tasks.some((task) => task.state === 'running')) return;
    // The real worker runs beside the chat; the mock has one reply area, so wait for open questions.
    if (view.live?.question) { later(1000, research); return; }
    later(900, () => {
      publish({ mind: { ...view.mind!, tasks: view.mind!.tasks.map((task) => task.id === next.id ? { ...task, state: 'running' } : task), stepsLeft: view.mind!.stepsLeft - 1 } });
      later(2500, () => {
        const now = view.mind!;
        publish({ mind: { ...now, tasks: now.tasks.filter((task) => task.id !== next.id), unread: now.unread + 1,
          proposals: [...now.proposals, { id: next.id, kind: 'post', title: 'A first Indie Hackers post', detail: 'Hey IH! We are building Dial, an AI coworker that… (draft)' }] } });
        stream('Okay, Indie Hackers looks like the spot. Build logs do well there. I drafted a first post, want to see it?');
      });
    });
  }
  return {
    subscribe(fn) { update = fn; update(view); return Promise.resolve(() => {}); },
    async send(_generation, text, images) {
      if (view.live?.working) throw new Error('Wait for the Collab chat to finish first');
      stopAll();
      const answer = `Preview reply to “${text}”${images?.length ? ` with ${images.length} image(s)` : ''}. This text streams in word by word so the reply area, scrolling and Copy can be checked without a running engine.`;
      publish({ expanded: true, live: { ...idle, working: true, activity: 'Thinking…' } });
      later(500, () => publish({ live: { ...idle, working: true, activity: 'Read README.md' } }));
      if (/approve|delete|run/i.test(text)) {
        pendingAnswer = answer;
        later(1000, () => publish({ live: { ...idle, working: true, activity: 'Waiting for your approval', approval: { id: 'preview-1', tool: 'bash', summary: 'rm -rf build/' } } }));
      } else if (/market|idea|plan/i.test(text)) {
        pendingAnswer = 'Got it. I’ll look into where people like that actually hang out and get back to you.';
        publish({ mind: { tasks: [
          { id: 11, goal: 'Compare Indie Hackers and r/SaaS posting rules', state: 'queued' },
          { id: 12, goal: 'Find what launch posts did well this month', state: 'queued' },
        ], leads: [
          { id: 1, title: 'Indie Hackers', why: 'Founders who match our audience post build logs there', source: 'https://www.indiehackers.com' },
          { id: 2, title: 'r/SaaS weekly thread', why: 'Self-promotion allowed in one thread', source: null },
        ], proposals: [], unread: 0, checkInAt: null, held: false, stepsLeft: 6 } });
        stream('Ugh, yeah, marketing’s rough when there’s no obvious place to start. Who are we trying to reach first?');
        later(120 * 22, () => publish({ live: { ...idle, working: true, activity: 'Waiting for your answer', question: { id: 'preview-q', text: 'Who should we reach first?', options: ['Indie developers', 'Small teams'], answerable: true } } }));
      } else {
        later(1000, () => stream(answer));
      }
    },
    async answer(_generation, _id, choice, text) {
      if (!view.live?.question) throw new Error('That question was already answered');
      publish({ live: { ...idle, working: true, activity: `You said: ${choice ?? text}` } });
      later(600, () => stream(pendingAnswer));
    },
    async autonomy(_generation, enabled) {
      if (view.mind) publish({ mind: { ...view.mind, held: !enabled, stepsLeft: enabled ? 6 : view.mind.stepsLeft } });
      if (enabled) research();
    },
    async research(_generation, topic) {
      const clean = topic?.trim();
      const goal = clean
        ? `Research topic: ${clean} — analyze the project, verify memory claims, and propose next steps`
        : 'Analyze the project, verify saved memory claims against the codebase, and identify next steps';
      const nowMind = view.mind ?? { tasks: [], leads: [], proposals: [], unread: 0, checkInAt: null, held: false, stepsLeft: 6 };
      publish({
        mind: {
          ...nowMind,
          held: false,
          stepsLeft: 6,
          tasks: [...nowMind.tasks, { id: Date.now(), goal, state: 'queued' }],
        },
      });
      research();
    },
    async expand(_generation, expanded) { publish({ expanded }); },
    async drag() {},
    async abort() { stopAll(); publish({ live: idle, notice: [view.revision + 1, 'Stopped.'] }); },
    async approve(_generation, _id, decision) {
      if (decision === 'deny') { publish({ live: idle, reply: [view.revision + 1, 'Understood, I left build/ alone.'] }); return; }
      publish({ live: { ...idle, working: true, activity: 'bash rm -rf build/' } });
      later(600, () => stream(pendingAnswer));
    },
    async open() { publish({ notice: [view.revision + 1, 'Preview: this would open the Collab chat in Dial.'] }); },
    async close() { publish({ notice: [view.revision + 1, 'Preview: this would close the companion.'] }); },
    async voice() { publish({ voice: view.voice ? null : 'Microphone listening' }); },
    async models() {
      return { current: ['anthropic', 'claude-sonnet'], choices: [
        { provider: 'anthropic', modelId: 'claude-sonnet', label: 'Claude Sonnet', featured: true },
        { provider: 'openai', modelId: 'gpt-5', label: 'GPT-5', featured: true },
        { provider: 'local', modelId: 'qwen', label: 'Qwen 3 (local)', featured: false },
      ] };
    },
    async chooseModel(_generation, _provider, modelId) { publish({ model: modelId === 'claude-sonnet' ? 'Claude Sonnet' : modelId }); },
    async prefs(_generation, speakReplies) { publish({ speakReplies }); },
    async image() {
      return {
        url: new URL('../../src-tauri/icons/128x128@2x.png', import.meta.url).href,
        name: 'dial-preview.png',
        path: 'src-tauri/icons/128x128@2x.png',
      };
    },
    async openUrl(_generation, url) {
      window.open(url, '_blank', 'noopener,noreferrer');
    },
  };
}

if (isTauri() || import.meta.env.DEV) createApp(Widget, { transport: isTauri() ? native : preview() }).mount('#app');
