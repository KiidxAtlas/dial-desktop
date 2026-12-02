import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, webkit } from 'playwright';
import { createServer } from 'vite';

const browserName = process.env.DIAL_UI_BROWSER ?? 'chromium';
const browserType = { chromium, webkit }[browserName];
assert.ok(browserType, `Unknown UI test browser: ${browserName}`);
let browser, server, origin;

before(async () => {
  server = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
  await server.listen();
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await browserType.launch();
});
after(async () => {
  try { await browser?.close(); }
  finally { await server?.close(); }
});

for (const [name, path, expected] of [
  ['providerScenarios', '/dev/ui-preview.html?state=idle', 7],
  ['sessionScenarios', '/dev/ui-preview.html?state=idle', 8],
  ['questionScenarios', '/dev/ui-preview.html?state=question', 3],
  ['companionScenarios', '/collab.html', 5],
  ['checkpointScenarios', '/dev/ui-preview.html?state=idle', 7],
]) {
  test(`${browserName}: ${name}`, { timeout: 60_000 }, async t => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      const response = await page.goto(origin + path);
      assert.ok(response?.ok(), `Could not open preview: ${response?.status()}`);
      if (path !== '/collab.html') {
        await page.waitForFunction(() => window.__preview?.snap?.workspace && document.querySelector('#app')?.childElementCount, { }, { timeout: 15_000 });
      }
      const results = await page.evaluate(async name => (await import('/dev/ui-regressions.js'))[name](), name);
      for (const result of results) t.diagnostic(result);
      assert.equal(new Set(results).size, expected, 'Unexpected number of completed scenarios');
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
}
