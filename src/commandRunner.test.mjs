import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

test('quoted arguments preserve drive and UNC paths and still support escaped quotes', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  t.after(() => vite.close());
  const { words } = await vite.ssrLoadModule('/src/commandRunner.ts');
  for (const [text, expected] of [
    [String.raw`move "C:\My Projects\dial" --flag`, ['move', String.raw`C:\My Projects\dial`, '--flag']],
    [String.raw`"\\server\share name\file.txt"`, [String.raw`\\server\share name\file.txt`]],
    [String.raw`"D:\work\\" next`, ['D:\\work\\', 'next']],
    [String.raw`set "say \"hello\"" ''`, ['set', 'say "hello"', '']],
    [String.raw`'C:\app dir' /etc/file`, [String.raw`C:\app dir`, '/etc/file']],
  ]) assert.deepEqual(words(text), expected, text);
});

test('dump and trace target the selected session; old engines never launch an unrelated terminal', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  t.after(() => vite.close());
  const { runTyped, terminalRequest } = await vite.ssrLoadModule('/src/commandRunner.ts');
  const { snapshot } = await vite.ssrLoadModule('/src/bridge.ts');
  const calls = [];
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (cmd, args) => {
    calls.push([cmd, args]); return { message: 'saved', url: 'http://127.0.0.1/' };
  } } };
  const selected = { workspace: { root: '/project' }, sessionId: 'A' };
  snapshot.value = { ...selected, sessionId: 'B' };
  for (const [name, rest, action] of [['dump', '', 'dump'], ['dump', 'anon', 'dump_anon'], ['trace', '', 'trace']]) {
    runTyped(selected, name, rest, [{ name, kind: 'builtin', rpc: { surface: 'method', method: 'session_diagnostic' } }]);
    assert.deepEqual(calls.pop(), ['engine_call', { workspaceRoot: '/project', method: 'session_diagnostic', params: { session_id: 'A', action } }]);
    runTyped(selected, name, rest, [{ name, kind: 'builtin', rpc: { surface: 'terminal' } }]);
    assert.equal(terminalRequest.value, null);
    assert.equal(calls.length, 0);
  }
});

test('session prefixes resolve across the whole project before choosing a tab', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  t.after(() => vite.close());
  const { runTyped } = await vite.ssrLoadModule('/src/commandRunner.ts');
  const { snapshot } = await vite.ssrLoadModule('/src/bridge.ts');
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const selected = { workspace: { root: '/project' } };
  snapshot.value = selected;
  const opened = [];
  let legacy = '';
  const catalogue = [{ session_id: 'abc1' }, ...Array.from({ length: 499 }, (_, n) => ({ session_id: `other${n}` })), { session_id: 'abc2' }];
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (cmd, args) => {
    if (cmd === 'resume') { opened.push(args.sessionId); return; }
    if (args.method === 'list_sessions') return { sessions: catalogue.slice(0, 500), total: catalogue.length, next_offset: catalogue.length > 500 ? 500 : null };
    assert.equal(args.method, 'resolve_session');
    if (legacy) throw new Error(legacy);
    const matches = catalogue.filter(row => row.session_id.startsWith(args.params.prefix));
    if (matches.length !== 1) throw new Error('session id prefix is ambiguous');
    return matches[0];
  } } };
  runTyped(selected, 'sessions', 'abc', []);
  await new Promise(setImmediate);
  assert.deepEqual(opened, [], 'a second match past the page boundary prevents resume');
  runTyped(selected, 'sessions', 'abc2', []);
  await new Promise(setImmediate);
  assert.deepEqual(opened, ['abc2']);
  legacy = 'unknown_method: unknown RPC method';
  runTyped(selected, 'sessions', 'abc', []);
  await new Promise(setImmediate);
  assert.deepEqual(opened, ['abc2'], 'a truncated legacy page is not proof of uniqueness');
  catalogue.splice(1);
  // Every text an engine without the method can produce reaches the fallback.
  for (legacy of ['unknown_method: unknown RPC method', 'unknown RPC method', 'unknown RPC method: the engine does not serve `resolve_session` on this connection', 'the engine does not serve `resolve_session` on this connection']) {
    opened.length = 0;
    runTyped(selected, 'sessions', 'abc', []);
    await new Promise(setImmediate);
    assert.deepEqual(opened, ['abc1'], `a complete legacy catalogue still works: ${legacy}`);
  }
});

test('engine errors read as one sentence without RPC wording', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  t.after(() => vite.close());
  const { readable } = await vite.ssrLoadModule('/src/engineTools.ts');
  for (const [error, expected] of [
    [new Error('agent busy; use steer, abort or approve'), 'Dial is busy; try again when the turn ends.'],
    ['busy: agent busy; use steer, abort or approve', 'Dial is busy; try again when the turn ends.'],
    ['busy: another skill change is still running', 'another skill change is still running'],
    ['invalid_params: Choose check, review or apply', 'Choose check, review or apply'],
    ['The agent busy light is on', 'The agent busy light is on'],
  ]) assert.equal(readable(error), expected);
});

test('changelog uses the Engine RPC and displays the returned sections', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  t.after(() => vite.close());
  const { runTyped, commandResult } = await vite.ssrLoadModule('/src/commandRunner.ts');
  const calls = [];
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (cmd, args) => {
    calls.push([cmd, args]);
    return { entries: [{ markdown: '## Unreleased' }, { markdown: '## 0.4.2' }] };
  } } };
  runTyped({ workspace: { root: '/project' } }, 'changelog', 'last 2', [
    { name: 'changelog', kind: 'builtin', rpc: { surface: 'method', method: 'changelog' } },
  ]);
  await new Promise(setImmediate);
  assert.deepEqual(calls, [['engine_call', { workspaceRoot: '/project', method: 'changelog', params: { args: 'last 2' } }]]);
  assert.equal(commandResult.value.text, '## Unreleased\n\n## 0.4.2');
});

test('project reports use advertised RPC methods and keep the CLI fallback for older engines', async t => {
  const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
  t.after(() => vite.close());
  const { runTyped, commandResult } = await vite.ssrLoadModule('/src/commandRunner.ts');
  const calls = [];
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (cmd, args) => {
    calls.push([cmd, args]);
    if (args.method === 'project_understanding' || args.kind === 'understanding') return {
      indexed_files: 48, saved_findings: 1, coverage_partial: true,
      architecture: { components: [{ area: 'src/parser', representative_files: ['src/parser/mod.rs'], status: 'fresh' }] },
      synthesis: { sections: [{ title: 'Parser architecture', summary: 'The parser owns syntax trees.', status: 'unchecked', sources: [{ path: 'src/parser/mod.rs' }] }] },
      findings: [{ topic: 'Parser entry point', summary: 'Parse starts here.', status: 'fresh', sources: [{ path: 'src/parser/mod.rs' }] }],
    };
    return { entries: [{ title: 'Recorded recipe' }] };
  } } };
  const snap = { workspace: { root: '/project' } };
  const commands = ['understanding', 'experience'].map(name => ({ name, kind: 'builtin', rpc: { surface: 'method', method: `project_${name}` } }));
  runTyped(snap, 'understanding', 'parser', commands);
  await new Promise(setImmediate);
  assert.match(commandResult.value.text, /48 files indexed · 1 saved findings · partial/);
  const [section, finding, component] = commandResult.value.rows;
  assert.equal(section.title, 'Parser architecture');
  assert.match(section.detail, /unchecked.*src\/parser\/mod\.rs.*owns syntax trees/s);
  assert.equal(finding.title, 'Parser entry point');
  assert.match(finding.detail, /fresh.*src\/parser\/mod\.rs.*Parse starts here/s);
  assert.equal(component.title, 'src/parser');
  runTyped(snap, 'experience', '', commands);
  await new Promise(setImmediate);
  assert.equal(commandResult.value.rows[0].title, 'Recorded recipe');
  assert.deepEqual(calls, [
    ['engine_call', { workspaceRoot: '/project', method: 'project_understanding', params: { query: 'parser' } }],
    ['engine_call', { workspaceRoot: '/project', method: 'project_experience', params: {} }],
  ]);
  runTyped(snap, 'experience', '', [{ name: 'experience', kind: 'builtin', rpc: { surface: 'terminal' } }]);
  await new Promise(setImmediate);
  assert.deepEqual(calls.at(-1), ['engine_report', { kind: 'experience', apply: false, target: null }]);
  assert.equal(commandResult.value.rows[0].title, 'Recorded recipe');
  runTyped(snap, 'understanding', 'parser', []);
  await new Promise(setImmediate);
  assert.deepEqual(calls.at(-1), ['engine_report', { kind: 'understanding', apply: false, target: 'parser' }]);
  assert.equal(commandResult.value.rows[0].title, 'Parser architecture');
});
