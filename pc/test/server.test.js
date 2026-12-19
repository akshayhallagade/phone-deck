'use strict';
// Starts the agent on a spare port and drives it like a phone would.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const PORT = 18765;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phonedeck-'));
let proc; let pin;

test.before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'backend', 'server.js'), '--no-open', '--no-tray'],
    { env: { ...process.env, PORT, PHONEDECK_DATA: dataDir } });
  // the PIN is never printed to a log any more: read it from the PC-only pairing info, like the pairing page does
  let buf = ''; proc.stdout.on('data', (d) => { buf += d; }); proc.stderr.on('data', (d) => { buf += d; });
  for (let i = 0; i < 60 && !pin; i++) {
    if (proc.exitCode !== null) throw new Error('server exited: ' + buf);
    try { pin = (await (await fetch(`http://127.0.0.1:${PORT}/api/local/info`)).json()).pin; } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
});
test.after(async () => {
  // Windows won't delete the folder until the server has really exited, and the programs it started too:
  // a git or cmd it was running in the folder would otherwise keep it open. /T ends the whole tree.
  if (proc.exitCode === null && proc.signalCode === null) {
    await new Promise((resolve) => {
      proc.once('exit', resolve);
      if (process.platform === 'win32') require('node:child_process').execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], () => {});
      else proc.kill();
    });
  }
  // Windows (often the virus scanner) can hold just-deleted files for a few seconds: keep trying, like pc.test.js
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const url = (p) => `http://127.0.0.1:${PORT}${p}`;
const pair = (body) => fetch(url('/api/pair'), { method: 'POST', body: JSON.stringify(body) });

function connect(token) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const queue = []; const waiters = [];
  ws.on('message', (d) => { const m = JSON.parse(d); const w = waiters.shift(); if (w) w(m); else queue.push(m); });
  const nextAny = () => new Promise((r) => { const m = queue.shift(); if (m) r(m); else waiters.push(r); });
  const next = async () => { for (;;) { const m = await nextAny(); if (m.t !== 'tile') return m; } };
  const closed = new Promise((r) => ws.on('close', (code) => r(code)));
  const opened = new Promise((r) => ws.on('open', () => { ws.send(JSON.stringify({ t: 'auth', token })); r(); }));
  return { ws, next, nextAny, closed, opened, send: (m) => ws.send(JSON.stringify(m)) };
}

let token;

test('serves the phone app', async () => {
  const res = await fetch(url('/'));
  assert.strictEqual(res.status, 200);
  assert.match(await res.text(), /Phone Deck/);
  assert.strictEqual((await fetch(url('/../package.json'))).status, 404);
});

test('wrong PIN is rejected, right PIN pairs', async () => {
  const bad = await pair({ pin: pin === '000000' ? '111111' : '000000' });
  assert.strictEqual(bad.status, 403);
  const ok = await pair({ pin, name: 'Test phone' });
  assert.strictEqual(ok.status, 200);
  token = (await ok.json()).token;
  assert.ok(token.length > 20);
  // PIN rotates after use
  assert.strictEqual((await pair({ pin })).status, 403);
});

test('unpaired socket is closed', async () => {
  const c = connect('nope');
  assert.strictEqual(await c.closed, 4001);
});

test('paired socket gets deck and runs actions', async () => {
  const c = connect(token);
  await c.opened;
  const init = await c.next();
  assert.strictEqual(init.t, 'init');
  assert.strictEqual(init.deck.pages[0].name, 'code');
  assert.ok(init.actions.some((a) => a.type === 'command'));

  // {projectDir} not set yet -> helpful error
  const dev = init.deck.pages.find((p) => p.id === 'git');
  c.send({ t: 'press', pageId: 'git', buttonId: dev.buttons[0].id, rid: 'a' });
  let r = await c.next();
  assert.strictEqual(r.ok, false);
  assert.match(r.message, /project folder/);

  c.send({ t: 'saveSettings', settings: { projectDir: dataDir, port: 1 } });
  const s = await c.next();
  assert.strictEqual(s.settings.projectDir, dataDir);
  assert.strictEqual(s.settings.port, 8765, 'port cannot be changed remotely');

  c.send({ t: 'test', rid: 'b', action: { type: 'command', command: 'echo hello-deck', cwd: '{projectDir}', mode: 'output' } });
  r = await c.next();
  assert.strictEqual(r.ok, true);
  assert.match(r.output.text, /hello-deck/);

  c.send({ t: 'test', rid: 'c', action: { type: 'command', command: 'exit 3', mode: 'output' } });
  r = await c.next();
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.output.code, 3);

  // save an edited deck
  init.deck.pages[0].name = 'Editor';
  c.send({ t: 'saveDeck', rid: 'd', deck: init.deck });
  r = await c.next();
  assert.strictEqual(r.t, 'saved');
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'deck.json'), 'utf8'));
  assert.strictEqual(saved.pages[0].name, 'Editor');

  // macro runs its steps in order
  c.send({ t: 'test', rid: 'm', action: { type: 'macro', steps: 'wait 10\nrun echo hi' } });
  r = await c.next();
  assert.strictEqual(r.ok, true, r.message);
  assert.match(r.message, /2 steps/);

  // live tiles: add a clock + command tile and expect pushes
  init.deck.pages[0].buttons[0].live = { type: 'command', command: 'echo tile-ok', interval: 5 };
  c.send({ t: 'saveDeck', rid: 'l', deck: init.deck });
  const seen = {};
  while (!seen.saved || !seen.tile) {
    const m = await c.nextAny();
    if (m.t === 'saved') seen.saved = true;
    if (m.t === 'tile' && m.value && m.value.value === 'tile-ok') seen.tile = m;
  }
  assert.strictEqual(seen.tile.key, init.deck.pages[0].id + ':' + init.deck.pages[0].buttons[0].id);

  c.send({ t: 'saveDeck', rid: 'e', deck: { pages: [] } });
  r = await c.next();
  assert.strictEqual(r.ok, false);
  c.ws.close();
});

test('pairing page is localhost-only data', async () => {
  const res = await fetch(url('/api/local/info'));
  const info = await res.json();
  assert.strictEqual(info.clients.length, 1);
  assert.ok(!('hash' in info.clients[0]));
  assert.match(info.qr, /<svg/);
});
