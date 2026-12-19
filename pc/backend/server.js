'use strict';
// Phone Deck agent: serves the phone web app over your local network and runs
// button actions on this PC.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

const store = require('./store');
const actions = require('./actions');
const tilesMod = require('./tiles');
const { input, openTarget, IS_WIN, volume } = require('./platform');
const { Spotify } = require('./spotify');
const { Obs, setShared: setSharedObs } = require('./obs');
const { createHub } = require('./hub');
const stream = require('./stream');
const transfer = require('./files-transfer');
const pkg = require('../package.json');
const { createTray, startupFile, hasStartup } = require('./tray');

const args = new Set(process.argv.slice(2));
const settings = store.getSettings();
const PORT = parseInt(process.env.PORT, 10) || settings.port || 8765;
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'mobile', 'web'); // phone screens
const UI_DIR = path.join(__dirname, '..', 'ui'); // PC screens: pair + settings
const APK_PATH = path.join(__dirname, '..', '..', 'dist', 'PhoneDeck.apk');

// ---------------------------------------------------------------- network
function lanAddresses() {
  const skip = /(vethernet|virtualbox|vmware|wsl|hyper-v|docker|loopback|tailscale|zerotier|vpn|bluetooth)/i;
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      out.push({ name, address: a.address, virtual: skip.test(name), mac: a.mac });
    }
  }
  const privateIp = (ip) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
  out.sort((x, y) => (x.virtual - y.virtual) || (privateIp(y.address) - privateIp(x.address)));
  return out;
}
function osLabel() {
  if (process.platform !== 'win32') return os.type();
  const build = Number(os.release().split('.')[2] || 0);
  return build >= 22000 ? 'Windows 11' : 'Windows 10';
}
const phoneUrl = () => `http://${(lanAddresses()[0] || { address: 'localhost' }).address}:${PORT}/`;

// ---------------------------------------------------------------- pairing
let pin = newPin();
function newPin() { return String(crypto.randomInt(0, 1e6)).padStart(6, '0'); }
const failures = new Map(); // ip -> { count, until }

function checkPin(ip, attempt) {
  const f = failures.get(ip) || { count: 0, until: 0 };
  if (f.until > Date.now()) return { ok: false, error: 'Too many wrong PINs. Wait a minute and try again.' };
  const ok = typeof attempt === 'string' && attempt.length === pin.length
    && crypto.timingSafeEqual(Buffer.from(attempt), Buffer.from(pin));
  if (ok) { failures.delete(ip); return { ok: true }; }
  f.count += 1;
  if (f.count >= 5) { f.count = 0; f.until = Date.now() + 60_000; pin = newPin(); printPairing(); }
  failures.set(ip, f);
  return { ok: false, error: 'Wrong PIN' };
}

async function printPairing() {
  const url = phoneUrl();
  const qr = await QRCode.toString(url, { type: 'terminal', small: true });
  if (process.stdout.isTTY) console.log('\n' + qr);
  console.log(`  Phone Deck v${pkg.version} is running.`);
  console.log(`  1. Scan the QR code with your phone (same Wi-Fi), or open: ${url}`);
  if (process.stdout.isTTY) console.log(`  2. Enter this PIN on your phone:  ${pin.slice(0, 3)} ${pin.slice(3)}`);
  else console.log('  2. The PIN is on the pairing page (tray icon > Pair a phone). It is never written to the log.');
  console.log(`  Pairing page on this PC: http://localhost:${PORT}/pair\n`);
}

// Settings and pairing open as their own app window (Edge "app mode": no tabs, no address bar), like a normal program.
// If Edge isn't there, they open in the default browser as before.
function appWindow(url) {
  // the Phone Deck desktop app (pc\desktop\publish), if it's built: one window, own icon
  // project folder: pc\desktop\publish; installed copy: three folders up ({app}\app\pc\backend -> {app})
  const exe = [path.join(__dirname, '..', 'desktop', 'publish', 'Phone Deck.exe'), path.join(__dirname, '..', '..', '..', 'Phone Deck.exe')].find((f) => fs.existsSync(f));
  if (exe) {
    require('child_process').spawn(exe, url.endsWith('/pair') ? ['pair'] : [], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles];
  const edge = pf.map((d) => d && path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find((f) => f && fs.existsSync(f));
  if (!edge) return openTarget(url).catch(() => {});
  require('child_process').spawn(edge, [`--app=${url}`, '--window-size=980,860'], { detached: true, stdio: 'ignore' }).unref();
}

// ---------------------------------------------------------------- problems
// Things that keep failing, in plain words, for the tray (turns red) and the settings window.
// Fed by the "[name] message" errors the helpers already print.
const PROBLEM_TEXT = {
  winhub: 'The Windows helper keeps failing: screens, windows and system info may not work.',
  'winhub-quick': 'The quick-settings helper keeps failing: Wi-Fi/Bluetooth/hotspot status may be wrong.',
  media: 'The media helper keeps failing: "now playing" may not update.',
  'input-helper': 'The keyboard/mouse helper keeps failing: buttons that press keys may not work.',
  'spotify-login': 'Spotify sign-in has expired. On the phone: media > spotify library > sign in again.',
  crash: 'Phone Deck hit unexpected errors. Open the log in the settings window for details.',
};
let tray = null;
const problems = new Map(); // key -> { text, count, first, last }
const errLog = new Map();   // key -> times of recent errors
function noteError(key) {
  if (!PROBLEM_TEXT[key]) return;
  const now = Date.now(); const t = (errLog.get(key) || []).filter((x) => now - x < 10 * 60000); t.push(now); errLog.set(key, t);
  const need = key === 'spotify-login' ? 1 : 3; // one expired login is enough; helpers get a few tries
  if (t.length < need) return;
  const p = problems.get(key);
  if (p) { p.count = t.length; p.last = now; return; }
  problems.set(key, { text: PROBLEM_TEXT[key], count: t.length, first: now, last: now });
  tray?.note('Phone Deck problem', PROBLEM_TEXT[key]);
  trayUpdate();
}
const consoleError = console.error.bind(console);
console.error = (...a) => {
  consoleError(...a);
  const first = String(a[0] ?? '');
  const m = /^\[([\w-]+)\]/.exec(first);
  if (m) noteError(m[1]);
  else if (/uncaught|unhandled/.test(String(a[1] ?? ''))) noteError('crash');
};
// a problem clears itself after 30 quiet minutes
setInterval(() => { for (const [k, p] of problems) if (Date.now() - p.last > 30 * 60000) { problems.delete(k); trayUpdate(); } }, 60000).unref();

// ---------------------------------------------------------------- tray icon
const offSince = new Map(); // phone id -> when it went away
const online = () => [...wss.clients].filter((w) => w.authed);
function trayUpdate() {
  if (!tray) return;
  const names = [...new Set(online().map((w) => store.listClients().find((c) => c.id === w.clientId)?.name).filter(Boolean))];
  const tailscale = lanAddresses().some((a) => /tailscale/i.test(a.name) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address));
  if (problems.size) tray.set('red', `Phone Deck · problem: ${[...problems.values()][0].text}`);
  else if (names.length) tray.set('green', `Phone Deck · ${names.join(', ')} connected`);
  else if (!tailscale && TS_EXE.includes('\\')) tray.set('red', 'Phone Deck · Tailscale is off: phone works only on home Wi-Fi'); // installed but off; no Tailscale at all is fine
  else tray.set('grey', 'Phone Deck · no phone connected');
}

// ---------------------------------------------------------------- phone app updates
// Which app version is in dist\PhoneDeck.apk, read with the Android SDK's aapt2 (cached until the file changes).
let apkInfo = { mtime: 0, v: null };
function apkVersion() {
  let st; try { st = fs.statSync(APK_PATH); } catch { return null; }
  if (st.mtimeMs === apkInfo.mtime) return apkInfo.v;
  apkInfo = { mtime: st.mtimeMs, v: null };
  // the installer ships PhoneDeck.apk.json with the version (no Android SDK on most PCs)
  try { const j = JSON.parse(fs.readFileSync(APK_PATH + '.json', 'utf8')); if (j.code) return (apkInfo.v = { code: j.code, name: j.name, size: st.size }); } catch { /* not there */ }
  try {
    const bt = path.join(process.env.ANDROID_HOME || path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk'), 'build-tools');
    const ver = fs.readdirSync(bt).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
    const out = require('child_process').execFileSync(path.join(bt, ver, 'aapt2.exe'), ['dump', 'badging', APK_PATH], { windowsHide: true, timeout: 15000 }).toString();
    const m = /versionCode='(\d+)' versionName='([^']+)'/.exec(out);
    if (m) apkInfo.v = { code: Number(m[1]), name: m[2], size: st.size };
  } catch { /* no SDK on this PC: no update offers */ }
  return apkInfo.v;
}

// ---------------------------------------------------------------- http
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

function send(res, status, body, type = 'application/json') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(data);
}

function readBody(req, limit = 10_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

// "Tailscale only" (settings window): answer only this PC and Tailscale addresses (encrypted), not plain home Wi-Fi.
const isTailscale = (ip) => { ip = String(ip).replace(/^::ffff:/, ''); const m = /^100\.(\d+)\./.exec(ip); return (m && m[1] >= 64 && m[1] <= 127) || /^fd7a:115c:a1e0:/i.test(ip); };
// Tailscale auto-pair: a phone signed in to the same Tailscale account as this PC pairs without the PIN.
// Asks this PC's own Tailscale ("whois"); shared-in devices and tagged devices belong to other users, so they still need the PIN.
const TS_EXE = ['C:\\Program Files\\Tailscale\\tailscale.exe', 'tailscale'].find((x) => !x.includes('\\') || fs.existsSync(x));
const tsJson = (args) => new Promise((res) => require('child_process').execFile(TS_EXE, [args[0], '--json', ...args.slice(1)], { windowsHide: true, timeout: 5000 }, (e, out) => { try { res(JSON.parse(out)); } catch { res(null); } }));
async function tsSameOwner(ip) {
  ip = String(ip).replace(/^::ffff:/, '');
  if (!isTailscale(ip) || store.getSettings().tsAutoPair === false) return false;
  const [me, who] = await Promise.all([tsJson(['status']), tsJson(['whois', ip])]);
  const mine = me?.Self?.UserID; const theirs = who?.Node?.User;
  return !!mine && mine === theirs && who?.UserProfile?.ID === mine && !(who.Node.Tags || []).length;
}
// Windows marks a new Wi-Fi "Public", and the firewall then keeps phones out (rules allow Private networks only).
// The pairing page and settings show it with a fix button. Answers at once with the last result; re-read at most every 30 s.
let pubNets = { at: 0, list: [], busy: false };
function publicNets() {
  if (IS_WIN && !pubNets.busy && Date.now() - pubNets.at > 30000) {
    pubNets.busy = true;
    require('child_process').execFile('powershell', ['-NoProfile', '-Command', "@(Get-NetConnectionProfile | ? { $_.NetworkCategory -eq 'Public' } | % { @{ name = $_.Name; alias = $_.InterfaceAlias; index = $_.InterfaceIndex } }) | ConvertTo-Json -Compress"],
      { windowsHide: true, timeout: 15000 }, (e, out) => {
        let l = []; try { l = [].concat(JSON.parse(String(out)) || []); } catch { /* keep none */ }
        pubNets = { at: Date.now(), busy: false, list: l.filter((n) => n && !/tailscale|vethernet|virtualbox|vmware|wsl/i.test(n.alias)) };
      });
  }
  return pubNets.list;
}
const pairAsks = new Map(); // Wi-Fi "Allow on the PC" requests: id -> { ip, name, at, token?, denied? }
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const allowedFrom = (req) => isLocal(req) || !store.getSettings().tailscaleOnly || isTailscale(req.socket.remoteAddress);

async function handleHttp(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (!allowedFrom(req)) return send(res, 403, 'Phone Deck only answers over Tailscale on this PC (settings window).', 'text/plain');

  try {
    // --- pairing endpoints
    if (p === '/api/pair/wait') { // the phone waits here while you decide on the PC
      const ask = pairAsks.get(url.searchParams.get('id') || '');
      if (!ask || ask.ip !== String(req.socket.remoteAddress).replace(/^::ffff:/, '')) return send(res, 404, { error: 'No longer waiting. Try again.' });
      if (ask.denied) { pairAsks.delete(ask.id); return send(res, 403, { error: 'Denied on the PC' }); }
      if (ask.token) { pairAsks.delete(ask.id); return send(res, 200, { token: ask.token, name: ask.name }); }
      return send(res, 202, { wait: ask.id });
    }
    if (p === '/api/pair' && req.method === 'POST') {
      const body = await readBody(req);
      if (body.auto) { // no PIN: your own Tailscale devices; on Wi-Fi it depends on settings › Connection › "Pairing on Wi-Fi"
        const ip = String(req.socket.remoteAddress).replace(/^::ffff:/, '');
        const name = String(body.name || 'Phone').slice(0, 40);
        if (await tsSameOwner(ip)) {
          const { token, client } = store.addClient(name);
          console.log(`Paired new device over Tailscale (same account): ${client.name}`);
          tray?.note('New phone paired', `${client.name} paired by itself: it's on your Tailscale account. Not you? Click here, then remove it.`);
          return send(res, 200, { token, name: client.name });
        }
        const mode = isTailscale(ip) ? 'pin' : store.getSettings().wifiPair === 'open' ? 'open' : 'allow';
        if (mode === 'open' && isPrivate(ip)) {
          const { token, client } = store.addClient(name);
          console.log(`Paired new device on Wi-Fi without a check: ${client.name}`);
          tray?.note('New phone paired', `${client.name} paired on Wi-Fi with no PIN. Not you? Click here, then remove it.`);
          return send(res, 200, { token, name: client.name });
        }
        if (mode === 'allow' && isPrivate(ip)) {
          for (const [k, v] of pairAsks) if (v.at < Date.now() - 120000) pairAsks.delete(k);
          let ask = [...pairAsks.values()].find((a) => a.ip === ip);
          if (!ask) {
            if (pairAsks.size >= 3) return send(res, 429, { error: 'Too many phones asking. Try again in 2 minutes.' });
            ask = { id: crypto.randomBytes(12).toString('hex'), ip, name, at: Date.now() }; pairAsks.set(ask.id, ask);
            console.log(`Phone asking to pair on Wi-Fi: ${name}`);
            tray?.note('A phone wants to pair', `${name} is asking. Open Phone Deck to Allow or Deny.`);
            appWindow(`http://localhost:${PORT}/settings`);
          }
          return send(res, 202, { wait: ask.id });
        }
        return send(res, 403, { error: 'Enter the PIN shown on the PC' });
      }
      const result = checkPin(req.socket.remoteAddress, String(body.pin || '').replace(/\D/g, ''));
      if (!result.ok) return send(res, 403, { error: result.error });
      const { token, client } = store.addClient(body.name);
      pin = newPin(); // one PIN pairs one phone
      console.log(`Paired new device: ${client.name}`);
      tray?.note('New phone paired', `${client.name} can now control this PC. Not you? Click here, then remove it.`);
      printPairing();
      return send(res, 200, { token, name: client.name });
    }

    // --- the newest phone app this PC has (the app offers to update when it is newer)
    if (p === '/api/app-version') return send(res, 200, apkVersion() || {});
    // --- discovery: lets the Android app find PCs on the Wi-Fi (no secrets here)
    if (p === '/api/hello') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      return send(res, 200, { app: 'phone-deck', host: os.hostname(), version: pkg.version, platform: process.platform, os: osLabel() });
    }

    // --- Spotify sign-in, opened in the PC browser (Spotify only allows a 127.0.0.1 callback)
    if (p === '/spotify/login' || p === '/spotify/callback') {
      if (!isLocal(req)) return send(res, 403, 'Only available on the PC running Phone Deck', 'text/plain');
      const page = (title, body) => send(res, 200, `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="background:#0B0E0C;color:#D7E5DB;font:15px monospace;padding:40px"><h2 style="color:#4ADE80">${title}</h2><p>${body}</p>`, 'text/html; charset=utf-8');
      if (p === '/spotify/login') {
        let to;
        try { to = spotify.loginUrl(); } catch (err) { return page('Spotify', err.message); }
        res.writeHead(302, { Location: to });
        return res.end();
      }
      try {
        await spotify.callback(url.searchParams);
        broadcast({ t: 'spotify', op: 'status', ok: true, data: spotify.status() });
        return page('Spotify connected', 'You can close this tab and use the media zone on your phone.');
      } catch (err) {
        return page('Spotify sign-in failed', String(err.message).replace(/</g, '&lt;'));
      }
    }

    // --- PC-only pages (pairing screen + device management)
    if (p === '/pair' || p === '/settings' || p.startsWith('/api/local/')) {
      if (!isLocal(req)) return send(res, 403, 'Only available on the PC running Phone Deck', 'text/plain');
      if (p === '/pair') return serveFile(res, path.join(UI_DIR, 'pair.html'));
      if (p === '/api/local/info') {
        const url = phoneUrl();
        const svg = (u) => QRCode.toString(u, { type: 'svg', margin: 1, width: 280 });
        const addresses = await Promise.all(lanAddresses().map(async (a) => {
          const u = `http://${a.address}:${PORT}/`;
          return { ...a, url: u, qr: await svg(u) }; // no PIN inside: the phone asks, you click Allow
        }));
        return send(res, 200, {
          url, pin, qr: await svg(url), addresses, publicNets: publicNets(),
          pairAsks: [...pairAsks.values()].filter((a) => !a.token && !a.denied && a.at > Date.now() - 120000).map((a) => ({ id: a.id, name: a.name, ip: a.ip })),
          clients: store.listClients().map(({ hash, ...c }) => ({ ...c, online: online().some((w) => w.clientId === c.id) })),
          dataDir: store.dataDir,
          apk: fs.existsSync(APK_PATH) ? { url: url + 'app.apk', qr: await svg(url + 'app.apk') } : null,
        });
      }
      if (p === '/api/local/problems/clear' && req.method === 'POST') { problems.clear(); errLog.clear(); trayUpdate(); return send(res, 200, { ok: true }); }
      if (p === '/api/local/second' && req.method === 'POST') { tray?.note('Phone Deck is already running', 'A second copy was started and closed itself. Click the tray icon for settings.'); return send(res, 200, { ok: true }); }
      if (p === '/settings') return serveFile(res, path.join(UI_DIR, 'settings.html'));
      if (p === '/api/local/status') {
        const st = store.getSettings();
        const ts = lanAddresses().find((a) => isTailscale(a.address));
        return send(res, 200, {
          version: pkg.version, host: os.hostname(), uptime: process.uptime(), memMB: Math.round(process.memoryUsage().rss / 1048576),
          supervised: !!process.env.PD_SUPERVISED, port: PORT, tailscale: ts?.address || '', wifi: (lanAddresses().find((a) => !a.virtual) || {}).address || '',
          tailscaleOnly: !!st.tailscaleOnly, tsAutoPair: st.tsAutoPair !== false, wifiPair: st.wifiPair === 'open' ? 'open' : 'allow',
          pairAsks: [...pairAsks.values()].filter((a) => !a.token && !a.denied && a.at > Date.now() - 120000).map((a) => ({ id: a.id, name: a.name, ip: a.ip })), hiddenZones: st.hiddenZones || [],
          pid: process.pid, publicNets: publicNets(),
          problems: [...problems].map(([key, p]) => ({ key, ...p })),
          phones: store.listClients().map(({ hash, ...c }) => ({ ...c, online: online().some((w) => w.clientId === c.id) })),
        });
      }
      if (p === '/api/local/settings' && req.method === 'POST') {
        const b = await readBody(req);
        const patch = {};
        if (typeof b.tailscaleOnly === 'boolean') patch.tailscaleOnly = b.tailscaleOnly;
        if (typeof b.tsAutoPair === 'boolean') patch.tsAutoPair = b.tsAutoPair;
        if (['allow', 'open'].includes(b.wifiPair)) patch.wifiPair = b.wifiPair;
        if (Array.isArray(b.hiddenZones)) patch.hiddenZones = b.hiddenZones.filter((z) => /^[a-z]{2,12}$/.test(z)).slice(0, 20);
        const s = store.saveSettings(patch);
        broadcast({ t: 'settings', settings: s });
        if (patch.tailscaleOnly) for (const w of wss.clients) if (w._socket && !isTailscale(w._socket.remoteAddress) && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(w._socket.remoteAddress)) w.close(4003, 'Tailscale only');
        return send(res, 200, { ok: true });
      }
      if (p === '/api/local/log') {
        let txt = ''; try { txt = fs.readFileSync(path.join(store.dataDir, 'agent.log'), 'utf8').slice(-60000); } catch { /* none */ }
        const lines = txt.split(/\r?\n/).filter((l) => l.trim() && !/\x1b\[/.test(l) && !/\bpin\b|token|secret|password/i.test(l)).slice(-150);
        return send(res, 200, { lines });
      }
      if (p === '/api/local/restart' && req.method === 'POST') {
        if (!process.env.PD_SUPERVISED) return send(res, 400, { error: 'Restart works when Phone Deck was started at sign-in (backend/run.js).' });
        send(res, 200, { ok: true }); tray?.stop(); return setTimeout(() => process.exit(75), 300);
      }
      if (p === '/api/local/private' && req.method === 'POST') { // "Make it Private": Windows asks for admin
        const { index } = await readBody(req); const n = publicNets().find((x) => x.index === index);
        if (!n || !Number.isInteger(index)) return send(res, 400, { error: 'That network is not Public any more' });
        require('child_process').execFile('powershell', ['-NoProfile', '-Command', `Start-Process powershell -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-Command','Set-NetConnectionProfile -InterfaceIndex ${index} -NetworkCategory Private'`],
          { windowsHide: true }, () => { pubNets.at = 0; publicNets(); }); // read again right after, so the warning goes away
        return send(res, 200, { ok: true });
      }
      if (p === '/api/local/new-pin' && req.method === 'POST') { pin = newPin(); printPairing(); return send(res, 200, { pin }); }
      if (p === '/api/local/pairask' && req.method === 'POST') { // Allow / Deny a phone asking on Wi-Fi
        const b = await readBody(req); const ask = pairAsks.get(b.id || '');
        if (!ask || ask.token || ask.denied) return send(res, 200, { error: 'That request is gone' });
        if (b.allow) { const { token, client } = store.addClient(ask.name); ask.token = token; ask.name = client.name; console.log(`Paired new device on Wi-Fi (allowed on the PC): ${client.name}`); }
        else ask.denied = true;
        return send(res, 200, { ok: true });
      }
      if (p === '/api/local/spotify') { // settings › Accounts: Spotify's sign-in (the token itself never leaves spotify.js)
        if (req.method !== 'POST') return send(res, 200, spotify.status());
        const b = await readBody(req);
        if (typeof b.clientId === 'string') { if (!/^[0-9a-f]{32}$/i.test(b.clientId.trim())) return send(res, 200, { error: 'A Spotify Client ID is 32 letters and numbers' }); store.saveSettings({ spotifyClientId: b.clientId.trim() }); }
        if (b.login) await openTarget(`http://127.0.0.1:${PORT}/spotify/login`);
        if (b.disconnect) { spotify.logout(); broadcast({ t: 'spotify', op: 'status', ok: true, data: spotify.status() }); }
        return send(res, 200, spotify.status());
      }
      if (p === '/api/local/games') { // settings › Games: the whole list, add by hand, hide
        if (req.method !== 'POST') return send(res, 200, await hubMgr.gamesDb());
        try { return send(res, 200, hubMgr.gamesEdit(await readBody(req))); } catch (e) { return send(res, 200, { error: e.message }); }
      }
      if (p === '/api/local/stores') { // game store accounts (Steam key, Epic sign-in): this PC only, like all /api/local
        if (req.method !== 'POST') return send(res, 200, hubMgr.stores.status());
        const b = await readBody(req); const st = b.store === 'steam' || b.store === 'epic' ? b.store : null;
        if (!st) return send(res, 400, { error: 'Unknown store' });
        if (b.login) { await openTarget(st === 'epic' ? hubMgr.stores.loginUrl : 'https://steamcommunity.com/dev/apikey'); return send(res, 200, { ok: true }); }
        if (b.disconnect) { hubMgr.stores.disconnect(st); return send(res, 200, { ok: true }); }
        try { return send(res, 200, await hubMgr.stores.connect(st, b.value)); } catch (e) { return send(res, 200, { error: e.message }); }
      }
      if (p === '/api/local/revoke' && req.method === 'POST') {
        const { id } = await readBody(req);
        store.removeClient(id);
        for (const ws of wss.clients) if (ws.clientId === id) ws.close(4001, 'Revoked');
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'Not found' });
    }

    // --- smooth live video of one screen (needs a one-time ticket from the logged-in connection)
    if (p === '/api/stream') return stream.serve(req, res, url);
    if (p === '/api/cover') { // a game's cover picture (backend/games.js); the key comes with the games list
      const f = await hubMgr.gameCover(url.searchParams.get('id'), url.searchParams.get('k'), url.searchParams.get('kind'));
      if (!f) return send(res, 404, 'no cover', 'text/plain');
      res.writeHead(200, { 'Content-Type': /\.png$/i.test(f) ? 'image/png' : 'image/jpeg', 'Cache-Control': 'max-age=86400' }); return fs.createReadStream(f).pipe(res);
    }
    // --- files page: download a PC file / upload a phone file (one-time tickets too)
    if (p === '/api/file' || p.startsWith('/api/file/')) return transfer.download(req, res, url);
    if (p === '/api/upload') return transfer.upload(req, res, url);

    // --- Android app download (built with mobile\android\build-apk.bat)
    if (p === '/app.apk') {
      return fs.readFile(APK_PATH, (err, data) => {
        if (err) return send(res, 404, 'The Android app has not been built yet. Run mobile\\android\\build-apk.bat on the PC.', 'text/plain');
        res.writeHead(200, {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Disposition': 'attachment; filename="PhoneDeck.apk"',
          'Content-Length': data.length,
        });
        res.end(data);
      });
    }

    // --- static phone app
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain');
    const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden', 'text/plain');
    return serveFile(res, file);
  } catch (err) {
    console.error(err);
    return send(res, 500, { error: err.message });
  }
}

function serveFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    send(res, 200, data, MIME[path.extname(file)] || 'application/octet-stream');
  });
}

// ---------------------------------------------------------------- websocket
const server = http.createServer(handleHttp);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2_500_000 });
wss.on('error', () => {}); // port problems are handled by server.on('error') below; without this ws re-throws them

function broadcast(msg, except) {
  const data = JSON.stringify(msg);
  for (const ws of wss.clients) if (ws.authed && ws !== except && ws.readyState === 1) ws.send(data);
}

// ---------------------------------------------------------------- live tiles
function actionCtx() {
  const s = store.getSettings();
  return { settings: s, dataDir: store.dataDir, vars: { projectDir: s.projectDir, home: os.homedir() } };
}

const spotify = new Spotify({
  dataDir: store.dataDir, port: PORT, openTarget,
  getClientId: () => String(store.getSettings().spotifyClientId || '').trim(),
});
const obs = new Obs({ dataDir: store.dataDir });
setSharedObs(obs);
const hubMgr = createHub({ wss, broadcast, getSettings: () => store.getSettings(), spotify, openTarget, obs });

const tiles = new tilesMod.TileManager({
  getDeck: () => store.getDeck(),
  getCtx: actionCtx,
  expandVars: actions.expandVars,
  onChange: (key, value) => broadcast({ t: 'tile', key, value }),
});

// ---------------------------------------------------------------- focused app (auto profiles)
const focus = { app: '', title: '' };
const GAME_PATH = /^[A-Z]:\\(My )?Games\\|\\steamapps\\common\\|\\Epic Games\\|\\XboxGames\\|\\Riot Games\\|\\EA Games\\|\\Ubisoft Game Launcher\\games\\|\\GOG Galaxy\\Games\\|\\Rockstar Games\\|\\Battle\.net\\|\\WindowsApps\\Microsoft\.(Minecraft|MinecraftUWP)/i;
const NOT_GAME = /^(chrome|msedge|firefox|brave|opera|vivaldi|explorer|vlc|mpc-hc64|mpc-be64|potplayermini64|wmplayer|powerpnt|excel|winword|code|obs64|zoom|teams|ms-teams|spotify|discord|applicationframehost|searchhost|lockapp)$/i;
const GAME_EXE = /^(valorant(-win64-shipping)?|fortniteclient-win64-shipping|gta5|rdr2|cs2|csgo|dota2|eldenring|r5apex|overwatch|rocketleague|minecraft\.windows|robloxplayerbeta|leagueclient|league of legends|cod|modernwarfare|forzahorizon[45]|pubg|tslgame)$/i;
let focusTimer = null;
function startFocusWatch() {
  if (!IS_WIN || focusTimer) return;
  let busy = false;
  focusTimer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const f = await input.foreground();
      if (f.app && (f.app !== focus.app || f.title !== focus.title)) { // the title too: a Meet tab in Chrome is a meeting
        Object.assign(focus, f);
        // File Explorer: also the folder it shows, so the phone's files page can open the same one
        const path = /^explorer$/i.test(f.app) ? await hubMgr.call('expath').catch(() => '') : undefined;
        // a game? by where its .exe lives (Steam, Epic, Xbox, Riot, EA, Ubisoft, GOG...) or a few known names; asked once per app
        if (f.app !== focus.gameApp) { focus.gameApp = f.app; const fp = await hubMgr.call('fgpath').catch(() => ({})); const exe = fp?.path || ''; focus.game = GAME_PATH.test(exe) || (/\\Google\\Play Games\\/i.test(exe) && f.title !== 'Google Play Games') || GAME_EXE.test(f.app) || (/^javaw$/i.test(f.app) && /minecraft/i.test(f.title)) || (!!fp?.full && !NOT_GAME.test(f.app) && !/\\(Windows|Microsoft Office|WindowsApps\\Microsoft\.(?!Minecraft))\\/i.test(exe)); } // full screen counts too, unless it's a browser, video player or office app
        broadcast({ t: 'focus', app: f.app, title: f.title, path, game: focus.game || undefined });
      }
    } catch { /* helper restarting */ }
    busy = false;
  }, 1000);
}
function stopFocusWatch() { clearInterval(focusTimer); focusTimer = null; }

// Only poll tiles and focus while at least one phone is connected.
function updateWatchers() {
  const any = [...wss.clients].some((ws) => ws.authed);
  if (any) { tiles.start(); startFocusWatch(); } else { tiles.stop(); stopFocusWatch(); }
  hubMgr?.watchUpdate(); // mic/camera, share, jobs, downloads: only while a phone is connected
}

function initPayload() {
  return {
    t: 'init',
    version: pkg.version,
    host: os.hostname(),
    platform: process.platform,
    deck: store.getDeck(),
    settings: store.getSettings(),
    actions: actions.describe(),
    tileTypes: tilesMod.describe(),
    tiles: tiles.values(),
    focus,
    mac: (lanAddresses().find((a) => !a.virtual) || {}).mac || '', // lets the phone wake this PC on home Wi-Fi
  };
}

wss.on('connection', (ws, req) => {
  if (!allowedFrom(req)) return ws.close(4003, 'Tailscale only');
  ws.authed = false;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  const authTimer = setTimeout(() => { if (!ws.authed) ws.close(4000, 'Auth timeout'); }, 10_000);
  const reply = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (!ws.authed) {
      if (msg.t !== 'auth') return ws.close(4002, 'Log in first'); // not 4001: that one makes the phone forget its login
      const client = store.findClientByToken(msg.token);
      if (!client) return ws.close(4001, 'Not paired');
      clearTimeout(authTimer);
      ws.authed = true;
      ws.clientId = client.id;
      store.touchClient(client.id);
      console.log(`${client.name} connected from ${req.socket.remoteAddress}`);
      // a note only when the phone was away a while (it reconnects quietly after every wake-up)
      if (Date.now() - (offSince.get(client.id) ?? 0) > 10 * 60000 && !online().some((w) => w !== ws && w.clientId === client.id)) tray?.note('Phone connected', `${client.name} is connected to this PC.`);
      offSince.delete(client.id);
      trayUpdate();
      reply(initPayload());
      return updateWatchers();
    }

    try {
      switch (msg.t) {
        case 'press': return await handlePress(msg, reply);
        case 'test': return await runAction(msg.action, msg.rid, reply);
        case 'saveDeck': {
          const deck = store.saveDeck(msg.deck);
          tiles.reload();
          reply({ t: 'saved', rid: msg.rid });
          return broadcast({ t: 'deck', deck }, ws);
        }
        case 'resetDeck': {
          const deck = store.resetDeck();
          tiles.reload();
          return broadcast({ t: 'deck', deck });
        }
        case 'saveSettings': {
          const allowed = ['projectDir', 'terminal', 'spotifyClientId', 'home'];
          const patch = Object.fromEntries(Object.entries(msg.settings || {}).filter(([k]) => allowed.includes(k)));
          const s = store.saveSettings(patch);
          tiles.pokeAll();
          return broadcast({ t: 'settings', settings: s });
        }
        case 'ping': return reply({ t: 'pong' });
        case 'volume': {
          const op = ['get', 'set', 'mute', 'unmute'].includes(msg.op) ? msg.op : 'get';
          const v = await volume(op, Number(msg.level));
          return broadcast({ t: 'volume', ...v });
        }
        default:
          if (await hubMgr.handle(msg, ws, reply)) return;
          return reply({ t: 'error', rid: msg.rid, message: 'Unknown message ' + msg.t });
      }
    } catch (err) {
      reply({ t: 'result', rid: msg.rid, ok: false, message: err.message });
    }
  });

  ws.on('close', () => {
    clearTimeout(authTimer); updateWatchers(); hubMgr.updateTimers();
    if (ws.clientId && !online().some((w) => w !== ws && w.clientId === ws.clientId)) offSince.set(ws.clientId, Date.now());
    setTimeout(trayUpdate, 100);
  });
});

async function handlePress({ pageId, buttonId, rid }, reply) {
  const deck = store.getDeck();
  const page = deck.pages.find((pg) => pg.id === pageId);
  const button = page && page.buttons.find((b) => b && b.id === buttonId);
  if (!button) return reply({ t: 'result', rid, ok: false, message: 'Button not found' });
  await runAction(button.action, rid, reply, button.label);
  if (button.live) tiles.poke(tilesMod.TileManager.key(pageId, buttonId));
}

async function runAction(action, rid, reply, label = '') {
  const ctx = actionCtx();
  const started = Date.now();
  try {
    const result = await actions.run(action, ctx);
    const ok = result.ok !== false;
    console.log(`▶ ${label || action?.type} ${ok ? 'ok' : 'failed'} (${Date.now() - started} ms)`);
    reply({ t: 'result', rid, ok, message: result.message || '', output: result.output, ms: Date.now() - started });
  } catch (err) {
    console.log(`▶ ${label || action?.type} error: ${err.message}`);
    reply({ t: 'result', rid, ok: false, message: err.message });
  }
}

// Drop dead connections so the phone reconnects cleanly after Wi-Fi changes.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 20_000).unref();

// ---------------------------------------------------------------- start
server.on('error', async (err) => {
  if (err.code !== 'EADDRINUSE') { console.error(err); return process.exit(1); }
  // Only one Phone Deck at a time: if the one on the port is ours, tell it (its tray shows a note) and leave quietly.
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/local/second`, { method: 'POST', signal: AbortSignal.timeout(3000) });
    if (r.ok) { console.log('Phone Deck is already running (see the tray icon by the clock). This copy is closing.'); return process.exit(0); }
  } catch { /* not ours */ }
  console.error(`Port ${PORT} is used by another program. Close it, or set another "port" in settings.json.`);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', async () => {
  console.log(`Data folder: ${store.dataDir}`);
  store.getDeck(); // create default deck on first run
  await printPairing();
  if (IS_WIN) input.start().catch((e) => console.error('Keyboard helper failed to start:', e.message));
  if (IS_WIN) hubMgr.call('ping').catch(() => {}); // start the Windows helper now (~2.5 s), not when the phone first asks; it closes itself after 5 quiet minutes
  if (!args.has('--no-tray')) {
    tray = createTray({
      onPair: () => appWindow(`http://localhost:${PORT}/pair`),
      onSettings: () => appWindow(`http://localhost:${PORT}/settings`),
      onLog: () => { const f = path.join(store.dataDir, 'agent.log'); require('child_process').spawn('notepad.exe', [f], { detached: true, stdio: 'ignore' }).unref(); },
      onRestart: () => {
        if (process.env.PD_SUPERVISED) { tray.stop(); return process.exit(75); } // backend/run.js starts it again
        if (!hasStartup()) return tray.note('Restart', 'Start Phone Deck again with start.bat (no sign-in start-up file found).');
        // start again 2 s after this copy has let go of the port
        require('child_process').spawn('cmd.exe', ['/d', '/c', `timeout /t 2 /nobreak >nul & start "" "${startupFile()}"`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        shutdown();
      },
      onQuit: shutdown,
    });
    trayUpdate(); setInterval(trayUpdate, 30000); // Tailscale switched on/off
  }
  if (!args.has('--no-open') && store.listClients().length === 0) {
    appWindow(`http://localhost:${PORT}/pair`);
  }
});

function shutdown() { tray?.stop(); tiles.stop(); stopFocusWatch(); input.stop(); hubMgr.stop(); process.exit(0); }
// One bad request must not take the whole agent down: log it (to agent.log via the startup script) and keep running.
process.on('uncaughtException', (err) => console.error(new Date().toISOString(), 'uncaught:', err?.stack || err));
process.on('unhandledRejection', (err) => console.error(new Date().toISOString(), 'unhandled:', err?.stack || err));
process.on('exit', (code) => console.error(new Date().toISOString(), 'agent exiting, code', code));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { server };
