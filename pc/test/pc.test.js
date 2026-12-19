'use strict';
// PC-side parts: Docker name safety, the auto-restart watcher, one copy at a time, the settings window's API.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { safeId } = require('../backend/docker');

const PORT = 18777;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phonedeck-pc-'));
const env = { ...process.env, PORT, PHONEDECK_DATA: dataDir };
const SRC = path.join(__dirname, '..', 'backend');
const url = (p) => `http://127.0.0.1:${PORT}${p}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function up(ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    try { return await (await fetch(url('/api/local/status'))).json(); } catch { /* not yet */ }
  }
  throw new Error('server did not come up');
}
let watcher;
test.before(async () => {
  watcher = spawn(process.execPath, [path.join(SRC, 'run.js'), '--no-open', '--no-tray'], { env, stdio: 'ignore' });
  await up();
});
test.after(async () => {
  watcher.kill();
  await new Promise((r) => (watcher.exitCode !== null ? r() : watcher.on('exit', r)));
  await sleep(500);
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

test('docker: only plain names reach the docker command line', () => {
  for (const ok of ['redis', 'my-app_1', 'a1b2c3d4e5f6', 'web.v2']) assert.strictEqual(safeId(ok), ok);
  for (const bad of ['', '-rf', '--privileged', 'a b', 'a;rm', 'x'.repeat(200), '../etc', '$(x)', null]) assert.throws(() => safeId(bad));
});

test('settings window API answers on this PC, with a problems list', async () => {
  const s = await up();
  assert.ok(Array.isArray(s.phones) && Array.isArray(s.problems));
  assert.strictEqual((await fetch(url('/settings'))).status, 200);
  const r = await fetch(url('/api/local/settings'), { method: 'POST', body: JSON.stringify({ hiddenZones: ['docker'] }) });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual((await up()).hiddenZones, ['docker']);
});

test('a second copy sees the first one and closes politely', async () => {
  const p = spawn(process.execPath, [path.join(SRC, 'server.js'), '--no-open', '--no-tray'], { env });
  let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  const code = await new Promise((r) => p.on('exit', r));
  assert.strictEqual(code, 0, out);
  assert.match(out, /already running/);
});

test('restart from the settings window: the watcher brings it back', async () => {
  await fetch(url('/api/local/restart'), { method: 'POST' }).catch(() => {});
  await sleep(1500);
  await up();
});

test('a crash is restarted too', async () => {
  const before = await up();
  process.kill(before.pid);
  await sleep(1000);
  const after = await up(20000);
  assert.notStrictEqual(after.pid, before.pid);
});
