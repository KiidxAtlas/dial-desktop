import assert from 'node:assert/strict';
import test from 'node:test';
import { startPreview } from '../dev/preview-backend.js';

function browserTab(t, response) {
  const win = {};
  // Like Tauri's Browser child webview: present but not replaceable or authorized.
  Object.defineProperty(win, '__TAURI_INTERNALS__', { value: Object.freeze({
    metadata: { currentWebview: { label: 'browser-1' } },
    invoke() { assert.fail('preview invoked native IPC'); },
  }) });
  const globals = { window: win, document: {}, location: { search: '?state=question' } };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { delete globalThis[key]; });
  }
  t.mock.method(globalThis, 'fetch', async path => {
    assert.equal(path, '/.tmp/ui-preview/question.json');
    return response;
  });
  return win;
}

test('preview subscribes and publishes snapshots without replacing the browser tab bridge', async t => {
  const win = browserTab(t, Response.json({ title: 'Fixture', sessions: [] }));
  await startPreview();
  const bridge = win.__dialDevInternals;
  assert.notEqual(bridge, win.__TAURI_INTERNALS__);
  assert.equal((await bridge.invoke('snapshot')).snapshot.title, 'Fixture');
  let title;
  await bridge.invoke('plugin:event|listen', { event: 'snapshot', handler: bridge.transformCallback(e => { title = e.payload.full.title; }) });
  win.__preview.snap = { ...win.__preview.snap, title: 'Updated' };
  assert.equal(title, 'Updated');
});

test('missing fixtures, including an HTML fallback, stop preview startup with recovery instructions', async t => {
  const win = browserTab(t, new Response('<html></html>', { headers: { 'content-type': 'text/html' } }));
  await assert.rejects(startPreview(), /npm run preview:ui -- --fixtures/);
  assert.equal(win.__dialDevInternals, undefined);
});
