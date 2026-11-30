// Static contract verification across Rust <-> TypeScript Tauri IPC and Desktop <-> Engine RPC.
// Prevents hand-mirrored wire names from silently drifting across crates or languages.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(SRC_DIR, '..');
const RUST_SRC = path.join(DESKTOP_ROOT, 'src-tauri', 'src');
const APP_RS = path.join(RUST_SRC, 'app.rs');
const ENGINE_RS = path.join(RUST_SRC, 'engine.rs');
const ENGINE_RPC_SCHEMA = path.resolve(DESKTOP_ROOT, '..', 'dial-engine', 'docs', 'rpc-schema.json');

function walkFiles(dir, exts) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, exts));
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function registeredTauriCommands(appRsText) {
  const match = appRsText.match(/tauri::generate_handler!\[([\s\S]*?)\]/);
  assert.ok(match, 'tauri::generate_handler![...] block must exist in app.rs');
  const commands = new Set();
  for (const raw of match[1].split(',')) {
    const cleaned = raw.replace(/\/\/[^\n]*/g, '').trim();
    if (!cleaned) continue;
    const leaf = cleaned.split('::').pop();
    if (leaf) commands.add(leaf);
  }
  return commands;
}

function captures(text, pattern) {
  return [...text.matchAll(pattern)].map((m) => m[1]);
}

// Method names in the `(Purpose::X, "method", params)` tuples that `Command::request` returns.
function commandMethods(engineRsText) {
  return captures(engineRsText, /\(\s*Purpose::\w+,\s*"([a-z0-9_]+)"/g);
}

// Method names passed straight to an `rpc("method", ...)` or `engine.rpc("method", ...)` call.
function directRpcMethods(rustText) {
  return captures(rustText, /\brpc\(\s*"([a-z0-9_]+)"/g);
}

// Method names the UI may call through `engine_call`: the `("method", seconds)` rows of `ENGINE_CALLS`.
function engineCallMethods(appRsText) {
  const list = appRsText.match(/const ENGINE_CALLS\b[^=]*=\s*&\[([\s\S]*?)\n\];/);
  assert.ok(list, 'const ENGINE_CALLS: &[...] = &[...]; must exist in app.rs');
  return captures(list[1], /\(\s*"([a-z0-9_]+)"\s*,\s*\d+\s*\)/g);
}

// Literal methods passed through the frontend helper must also exist in the Tauri allowlist.
function frontendEngineMethods(text) {
  return captures(text, /\b(?:engineCall|tryEngine)(?:<[^()]*?>)?\(\s*['"]([a-z0-9_]+)['"]/g);
}

test('every frontend invoke() target is registered in Tauri generate_handler', () => {
  const registered = registeredTauriCommands(fs.readFileSync(APP_RS, 'utf8'));
  assert.ok(registered.size > 50, `expected >50 registered commands, found ${registered.size}`);

  const files = walkFiles(SRC_DIR, ['.ts', '.vue']);
  const missing = [];
  const invokePattern = /\binvoke(?:<[^()]*>)?\(\s*['"]([a-zA-Z0-9_]+)['"]/g;
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    let m;
    while ((m = invokePattern.exec(text)) !== null) {
      const cmd = m[1];
      if (!registered.has(cmd)) {
        missing.push(`${path.relative(DESKTOP_ROOT, file)}: ${cmd}`);
      }
    }
  }
  assert.deepEqual(
    missing,
    [],
    `Frontend calls unregistered Tauri command(s):\n${missing.join('\n')}`,
  );
});

test('the engine method extractors find renamed methods in each form Desktop sends them', () => {
  assert.deepEqual(
    commandMethods(`Self::Abort => (Purpose::Abort, "abort", json!({})),
      Self::ListSessions => (
          Purpose::Sessions,
          "list_sessionz",
          json!({ "limit": SESSION_PAGE }),
      ),`),
    ['abort', 'list_sessionz'],
  );
  assert.deepEqual(
    directRpcMethods(`rpc("set_modle", json!({}))?;
      tab.engine.as_ref().ok_or("Dial is not connected")?.rpc(
          "delete_local_model",
          serde_json::json!({}),
      )?`),
    ['set_modle', 'delete_local_model'],
  );
  assert.deepEqual(
    engineCallMethods(`const ENGINE_CALLS: &[(&str, u64)] = &[
    ("usage", 60),
    // Slash commands.
    ("runtime_updat", 1800),
];`),
    ['usage', 'runtime_updat'],
  );
  assert.deepEqual(
    frontendEngineMethods(`engineCall<T>("runtime_updat", params, root, scope); tryEngine('set_modle');`),
    ['runtime_updat', 'set_modle'],
  );
});

test('frontend engine helpers only call methods registered in the Tauri allowlist', () => {
  const allowed = new Set(engineCallMethods(fs.readFileSync(APP_RS, 'utf8')));
  const missing = [];
  let checked = 0;
  for (const file of walkFiles(SRC_DIR, ['.ts', '.vue'])) {
    for (const method of frontendEngineMethods(fs.readFileSync(file, 'utf8'))) {
      checked++;
      if (!allowed.has(method)) missing.push(`${path.relative(DESKTOP_ROOT, file)}: ${method}`);
    }
  }
  assert.ok(checked > 50, `expected >50 literal helper calls, found ${checked}`);
  assert.deepEqual(missing, [], `Frontend calls unlisted engine methods:\n${missing.join('\n')}`);
});

test('every RPC method Desktop sends exists in dial-engine rpc-schema.json', (t) => {
  if (!fs.existsSync(ENGINE_RPC_SCHEMA)) {
    t.skip('sibling dial-engine checkout not present');
    return;
  }
  const schema = JSON.parse(fs.readFileSync(ENGINE_RPC_SCHEMA, 'utf8'));
  const requestVariants = schema?.$defs?.request?.oneOf ?? [];
  const declared = new Set(
    requestVariants
      .map((variant) => variant?.properties?.method?.const)
      .filter((name) => typeof name === 'string'),
  );
  assert.ok(declared.size > 40, `expected >40 RPC methods in schema, found ${declared.size}`);

  const unknown = [];
  const check = (file, methods) => {
    for (const method of methods) {
      if (!declared.has(method)) unknown.push(`${path.relative(DESKTOP_ROOT, file)}: ${method}`);
    }
  };

  const rpcCallPattern = /\bworkspace_rpc(?:_scoped)?\([\s\S]{0,160}?"([a-z0-9_]+)"/g;
  for (const file of walkFiles(RUST_SRC, ['.rs'])) {
    const text = fs.readFileSync(file, 'utf8');
    check(file, captures(text, rpcCallPattern));
    // Test doubles may answer made-up methods; only shipped code is held to the schema.
    const isTest = path.relative(RUST_SRC, file).split(path.sep).some((part) => /^tests(\.rs)?$/.test(part));
    if (!isTest) check(file, directRpcMethods(text));
  }

  // A pattern that stops matching must fail here instead of passing with nothing checked.
  const engineRs = fs.readFileSync(ENGINE_RS, 'utf8');
  const commands = commandMethods(engineRs);
  assert.ok(commands.length > 30, `expected >30 Command::request methods in engine.rs, found ${commands.length}`);
  check(ENGINE_RS, commands);
  const direct = directRpcMethods(engineRs);
  assert.ok(direct.length > 4, `expected >4 rpc("method") calls in engine.rs, found ${direct.length}`);

  const engineCalls = engineCallMethods(fs.readFileSync(APP_RS, 'utf8'));
  assert.ok(engineCalls.length > 80, `expected >80 ENGINE_CALLS methods in app.rs, found ${engineCalls.length}`);
  check(APP_RS, engineCalls);

  assert.deepEqual(
    unknown,
    [],
    `Desktop calls RPC method(s) missing from dial-engine/docs/rpc-schema.json:\n${unknown.join('\n')}`,
  );
});
