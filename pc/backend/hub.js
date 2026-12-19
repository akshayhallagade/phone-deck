'use strict';
// Live data and controls for the v2 zones: PC stats, now playing, per-app volume,
// screens (brightness, windows) and Spotify. Phones say which streams they want
// with {t:'watch', topics:[...]}; streams only poll while someone watches.

const fs = require('fs');
const path = require('path');
const { hub, media, input, IS_WIN } = require('./platform');
const { VK, parseShortcut } = require('./platform/keys');
const store = require('./store');
const stream = require('./stream');
const { createFocus } = require('./focus');
const { createPower } = require('./power');
const { createQuick } = require('./quick');
const { createDocker } = require('./docker');
const { execFile } = require('child_process');

// ---- Windows virtual desktops (Task View). They are shared by all screens: switching changes every monitor.
const VD_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VirtualDesktops';
const reg = (args) => new Promise((res) => execFile('reg', args, { windowsHide: true }, (e, out) => res(e ? '' : out)));
/** Registry bytes of a GUID -> "{D0417772-CB6F-...}" (the first three parts are stored backwards). */
function guidOf(hex) {
  const b = hex.match(/../g); const r = (a) => a.slice().reverse().join('');
  return `{${r(b.slice(0, 4))}-${r(b.slice(4, 6))}-${r(b.slice(6, 8))}-${b.slice(8, 10).join('')}-${b.slice(10, 16).join('')}}`.toUpperCase();
}
async function desktops() {
  const top = await reg(['query', VD_KEY]);
  const ids = ((top.match(/VirtualDesktopIDs\s+REG_BINARY\s+([0-9A-F]*)/i) || [])[1] || '').match(/.{32}/g) || [];
  const cur = (top.match(/CurrentVirtualDesktop\s+REG_BINARY\s+([0-9A-F]{32})/i) || [])[1];
  const names = await reg(['query', VD_KEY + '\\Desktops', '/s']);
  const list = ids.map((h, i) => {
    const id = guidOf(h);
    const sec = names.split(/\r?\n(?=HKEY)/).find((s) => s.toUpperCase().includes(id)) || '';
    return { id, name: ((sec.match(/\sName\s+REG_SZ\s+(.*)/) || [])[1] || `Desktop ${i + 1}`).trim(), cur: !!cur && h.toUpperCase() === cur.toUpperCase() };
  });
  return list;
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- NVIDIA graphics card: usage, temperature, memory (asked at most every 3 s; null if there is no nvidia-smi)
let gpu = { at: 0, v: null, busy: false };
function gpuNow() {
  if (!gpu.busy && Date.now() - gpu.at > 3000) {
    gpu.busy = true;
    execFile('nvidia-smi', ['--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 4000 }, (e, out) => {
      gpu.busy = false; gpu.at = Date.now();
      const p = !e && String(out).split('\n')[0].split(',').map((x) => x.trim());
      gpu.v = p && p.length === 5 ? { name: p[0].replace(/^NVIDIA (GeForce )?/, ''), use: +p[1], temp: +p[2], mem: +p[3], memTotal: +p[4] } : null;
    });
  }
  return gpu.v;
}

// Ending these would crash Windows or Phone Deck itself, so the phone can't end them.
const KEEP = new Set(['system', 'idle', 'registry', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'svchost', 'dwm', 'explorer', 'fontdrvhost', 'memory compression', 'node', 'powershell', 'conhost', 'wscript', 'sihost', 'ctfmon', 'audiodg']);
function endProcess(name) {
  name = String(name || '');
  if (!/^[\w .()+-]{1,80}$/.test(name)) throw new Error('Unknown program');
  if (KEEP.has(name.toLowerCase())) throw new Error(`${name} keeps Windows or Phone Deck running, so it can't be ended from here`);
  return new Promise((res, rej) => execFile('taskkill', ['/F', '/IM', name + '.exe'], { windowsHide: true }, (e, out, err) => (e ? rej(new Error(String(err || e.message).trim().split('\n')[0])) : res({ message: `ended ${name}` }))));
}
/** Go to desktop number i (Ctrl+Win+arrow, one step at a time, like you would by hand). */
async function vdSwitch(i) {
  const list = await desktops(); const from = list.findIndex((d) => d.cur); const to = Math.max(0, Math.min(list.length - 1, i));
  if (from < 0) return;
  for (let k = 0; k < Math.abs(to - from); k++) { await input.combo([VK.ctrl, VK.win, to > from ? VK.right : VK.left]); await pause(250); }
}

const STREAMS = {
  stats: { every: 2000 },
  media: { every: 1500 },
  sessions: { every: 2500 },
  windows: { every: 2000 },
  obs: { every: 1000, any: true },
};

/**
 * Start lists every pin in order, a folder's apps next to each other, but never says where a folder starts or ends.
 * Keep our folders (names + members) and fit them to Start's order: a folder's apps that sit together stay in it,
 * a new pin Start put between them joins it, a member that moved away leaves it, unpinned apps disappear.
 */
function mergeStart(layout, P) {
  const groups = layout.filter((x) => x.type === 'group');
  const SINGLE = {}; // a pin we already knew as a single app: it never joins a folder by itself
  const singles = new Set(layout.filter((x) => x.type === 'app').map((x) => x.id));
  const lab = P.map((id) => groups.find((g) => g.apps.includes(id)) || (singles.has(id) ? SINGLE : null));
  for (const g of groups) {
    const pos = lab.map((l, i) => (l === g ? i : -1)).filter((i) => i >= 0);
    if (!pos.length) continue;
    const runs = [[pos[0]]];
    for (let k = 1; k < pos.length; k++) {
      const clean = lab.slice(pos[k - 1] + 1, pos[k]).every((l) => l === null || l === g);
      if (clean) runs[runs.length - 1].push(pos[k]); else runs.push([pos[k]]);
    }
    const core = runs.reduce((a, r) => (r.length > a.length ? r : a));
    for (const p of pos) if (!core.includes(p)) lab[p] = null;
    for (let i = core[0]; i <= core[core.length - 1]; i++) if (lab[i] === null) lab[i] = g;
  }
  const out = []; const seen = new Set();
  P.forEach((id, i) => {
    const g = lab[i];
    if (!g || g === SINGLE) out.push({ type: 'app', id });
    else if (!seen.has(g)) { seen.add(g); out.push({ type: 'group', name: g.name, apps: P.filter((_, j) => lab[j] === g) }); }
  });
  return out;
}

function createHub({ wss, broadcast, getSettings, spotify, openTarget, obs }) {
  const timers = {};
  const last = {};
  let monitors = null;
  const briQueue = {};

  const focus = createFocus({ hub, input, parseShortcut, broadcast }); // meeting helpers + focus timer (backend/focus.js)
  const power = createPower({ broadcast }); // sleep / restart / timers / battery (backend/power.js)
  const quick = createQuick(); // Wi-Fi / Bluetooth / hotspot (backend/quick.js)
  const docker = createDocker({ runInTerminal: require('./platform').runInTerminal }); // containers, images (backend/docker.js)
  // Background scans (games, installs/builds, share bars) get their own helper: the main one answers one request at a time,
  // and behind these slow ones (app icons ~4 s, process lists ~1 s) the live stats/windows timed out after a restart.
  const bg = new (require('./platform').LineHelper)('winhub.ps1', 'winhub-bg');
  // the Start menu's own "Games" folder (apps.json layout) and the app list, so the games page matches what you pinned
  const startGames = async () => { if (!appsCache) { appsCache = await bg.call('apps'); appsAt = Date.now(); } const g = (appsData().layout || []).find((x) => x.type === 'group' && /^games?$/i.test(x.name || '')); return { ids: g?.apps || [], apps: appsCache }; };
  const accounts = require('./accounts').createAccounts({ dataDir: store.dataDir, steamRoot: () => games.steamRoot() });
  const games = require('./games').createGames({ accounts, hub: bg, input, parseShortcut, openTarget, dataDir: store.dataDir, startGames, micState: () => focus.micState(), launchApp: (id) => hub.call('launch', Buffer.from(id).toString('base64')) }); // the games page (backend/games.js)
  // mic/camera, screen share, installs and builds, downloads (backend/watch.js)
  const watch = require('./watch').createWatch({ hub: bg, input, parseShortcut, liveUse: require('./focus').liveUse, broadcast, games, phones: () => [...wss.clients].filter((w) => w.authed).length });
  const watchers = (topic) => [...wss.clients].filter((ws) => ws.authed && ws.topics && ws.topics.has(topic));
  const sendTo = (topic, msg) => { const data = JSON.stringify(msg); for (const ws of watchers(topic)) if (ws.readyState === 1) ws.send(data); };
  if (obs) obs.onState = (st) => { const key = JSON.stringify(st); if (key !== last.obs) { last.obs = key; sendTo('obs', { t: 'obs', state: st }); } };

  async function poll(topic) {
    try {
      if (topic === 'stats') sendTo('stats', { t: 'stats', ...(await hub.call('stats')), gpu: gpuNow(), at: Date.now() });
      if (topic === 'sessions') {
        const list = await hub.call('sessions');
        const key = JSON.stringify(list.map((s) => [s.name, s.level, s.muted, s.active]));
        if (key !== last.sessions) { last.sessions = key; sendTo('sessions', { t: 'sessions', list }); }
      }
      if (topic === 'windows') {
        const list = await hub.call('windows');
        const key = JSON.stringify(list);
        if (key !== last.windows) { last.windows = key; sendTo('windows', { t: 'windows', list, screens: monitors || await screens() }); }
        // desktops made, closed, renamed or switched on the PC show up on the phone too
        const vd = await desktops(); const vkey = JSON.stringify(vd);
        if (vd.length && vkey !== last.vd) { last.vd = vkey; sendTo('windows', { t: 'vd', list: vd }); }
      }
      if (topic === 'media') await pollMedia();
      if (topic === 'obs' && obs) await obs.tick();
    } catch (err) {
      if (last['err' + topic] !== err.message) { last['err' + topic] = err.message; console.error(`[${topic}]`, err.message); }
    }
  }

  // Every player Windows knows (Spotify, each browser tab, VLC...). The "main" one (playing first,
  // then Spotify, then the first) is also sent as t:'media' for the classic views.
  const keyOf = (s) => `${s.aumid}|${s.title}|${s.artist}`;
  async function pollMedia(force) {
    const list = (await media.call('list')) || [];
    const now = Date.now();
    for (const s of list) { s.key = keyOf(s); s.at = now; }
    const main = list.find((s) => s.playing) || list.find((s) => /spotify/i.test(s.aumid)) || list[0];
    const s = main ? { ...main } : { none: true };
    const key = s.none ? 'none' : s.key;
    // Position moves every poll; only push when something else changed or every ~5s to resync.
    const sig = JSON.stringify(list.map((x) => ({ ...x, position: undefined, at: undefined })));
    const changed = force || sig !== last.mediaSig;
    if (changed || now - (last.mediaAt || 0) > 5000) {
      last.mediaSig = sig; last.mediaAt = now;
      sendTo('media', { t: 'media', ...s, at: now });
      sendTo('media', { t: 'mediaList', list });
    }
    if (force) last.arts = new Map();
    last.arts = last.arts || new Map();
    for (const x of list) {
      if (last.arts.has(x.key)) continue;
      let art = '';
      if (x.hasArt) { try { art = await media.call('artof', x.idx); } catch { art = ''; } }
      last.arts.set(x.key, art);
      if (last.arts.size > 12) last.arts.delete(last.arts.keys().next().value);
      sendTo('media', { t: 'mediaArt', key: x.key, art });
    }
    if (force) for (const x of list) sendTo('media', { t: 'mediaArt', key: x.key, art: last.arts.get(x.key) || '' });
    last.mediaKey = key;
  }

  function updateTimers() {
    for (const [topic, cfg] of Object.entries(STREAMS)) {
      const want = (IS_WIN || cfg.any) && watchers(topic).length > 0;
      if (want && !timers[topic]) {
        let busy = false;
        const tick = async () => { if (busy) return; busy = true; await poll(topic); busy = false; };
        tick();
        timers[topic] = setInterval(tick, cfg.every);
      } else if (!want && timers[topic]) {
        clearInterval(timers[topic]); delete timers[topic];
        if (topic === 'media') { last.mediaKey = null; last.mediaSig = null; last.arts = null; }
        if (topic === 'windows' || topic === 'sessions') { last[topic] = null; last.vd = null; }
      }
    }
  }

  async function screens(fresh) {
    if (!fresh && monitors) return monitors;
    monitors = await hub.call('monitors');
    return monitors;
  }

  async function homeLayout() {
    const mons = await screens();
    const laptop = mons.find((m) => m.laptop);
    const other = mons.find((m) => !m.laptop) || mons[0];
    if (!laptop || !other || laptop === other) throw new Error('Home layout needs the laptop screen and one more screen');
    const home = getSettings().home || { laptop: ['chrome', 'msedge', 'firefox'], other: ['code'] };
    const wins = await hub.call('windows');
    let moved = 0;
    for (const w of wins) {
      const app = w.app.toLowerCase();
      const dev = home.laptop.includes(app) ? laptop.dev : home.other.includes(app) ? other.dev : null;
      if (!dev) continue;
      await hub.call('tomon', w.hwnd, dev);
      if (!w.max) await hub.call('max', w.hwnd);
      moved++;
    }
    return moved;
  }

  async function windowOp(m) {
    const hwnd = Number(m.hwnd) || 0;
    const dev = (d) => { if (!/^\\\\\.\\[A-Za-z0-9]+$/.test(String(d || ''))) throw new Error('Unknown screen'); return d; };
    switch (m.op) {
      case 'focus': return hub.call('focus', hwnd);
      case 'tomon': return hub.call('tomon', hwnd, dev(m.dev));
      case 'other': {
        const mons = await screens();
        const wins = await hub.call('windows');
        const w = hwnd ? wins.find((x) => x.hwnd === hwnd) : wins.find((x) => x.fg);
        if (!w) throw new Error('No window is focused');
        const to = mons.find((x) => x.dev !== w.mon);
        if (!to) throw new Error('Only one screen is connected');
        return hub.call('tomon', w.hwnd, to.dev);
      }
      case 'place': {
        const r = (m.rect || []).map((v) => Math.max(0, Math.min(1000, Math.round(v))));
        if (r.length !== 4) throw new Error('Bad layout');
        return hub.call('place', hwnd, m.dev ? dev(m.dev) : '-', ...r);
      }
      case 'max': return hub.call('max', hwnd);
      case 'maximize': return hub.call('maximize', hwnd); // snap "full": always fill, never toggle back
      case 'min': return hub.call('min', hwnd);
      case 'close': return hub.call('close', hwnd);
      case 'minall': return hub.call('minall');
      case 'swap': {
        const mons = await screens();
        if (mons.length < 2) throw new Error('Only one screen is connected');
        return hub.call('swap', mons[0].dev, mons[1].dev);
      }
      case 'home': return homeLayout();
      default: throw new Error('Unknown window action');
    }
  }

  /** Workspaces: remember where every window sits (by app + title, since window ids change) and put them back. */
  // ---------------------------------------------------------------- web page
  const BROWSERS = ['chrome', 'msedge', 'brave', 'firefox', 'opera', 'vivaldi', 'arc'];
  const browserName = { chrome: 'Chrome', msedge: 'Edge', brave: 'Brave', firefox: 'Firefox', opera: 'Opera', vivaldi: 'Vivaldi', arc: 'Arc' };
  /** The browser window you used last (the window list is in front-to-back order). */
  async function browserWin() {
    const w = (await hub.call('windows')).find((x) => BROWSERS.includes(String(x.app).toLowerCase()) && !x.min)
      || (await hub.call('windows')).find((x) => BROWSERS.includes(String(x.app).toLowerCase()));
    return w || null;
  }
  // Servers worth showing: dev tools and databases, not Windows' own background services.
  const DEV = /^(node|bun|deno|python[w3]?|java|php|php-cgi|ruby|go|dotnet|nginx|httpd|caddy|postgres|mysqld|mariadbd|redis-server|mongod|com\.docker\.backend|wslrelay|vite|uvicorn|gunicorn|hugo)$/i;
  const PORT_NAME = { 5432: 'postgres', 6379: 'redis', 3306: 'mysql', 27017: 'mongo', 5173: 'vite', 3000: 'dev', 8080: 'api', 4200: 'angular', 9200: 'elastic', 11434: 'ollama' };
  const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { windowsHide: true, timeout: 8000, maxBuffer: 4 << 20 }, (e, out) => res(e ? '' : String(out))));
  async function listeningServers() {
    const [ns, tl] = await Promise.all([run('netstat', ['-ano', '-p', 'tcp']), run('tasklist', ['/fo', 'csv', '/nh'])]);
    const names = new Map();
    for (const line of tl.split(/\r?\n/)) { const m = line.match(/^"([^"]+)","(\d+)"/); if (m) names.set(m[2], m[1].replace(/\.exe$/i, '')); }
    const seen = new Map();
    for (const line of ns.split(/\r?\n/)) {
      const m = line.match(/^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)/); if (!m) continue;
      const port = +m[2]; const app = names.get(m[3]) || '?';
      if (port === Number(process.env.PORT || 8765) || port >= 49152 || !DEV.test(app) || seen.has(port)) continue;
      const kind = /docker|wslrelay/i.test(app) ? 'docker' : app.toLowerCase();
      seen.set(port, { port, app: kind, name: PORT_NAME[port] && kind !== PORT_NAME[port] ? `${PORT_NAME[port]}` : kind, web: !/^(5432|6379|3306|27017)$/.test(String(port)) });
    }
    return [...seen.values()].sort((a, b) => a.port - b.port);
  }
  const sitesFile = path.join(store.dataDir, 'sites.json');
  const SITE_SEED = [{ url: 'https://github.com', name: 'github' }, { url: 'https://claude.ai', name: 'claude' }, { url: 'http://localhost:3000', name: 'localhost' }];
  // One list per browser: { chrome: [...], msedge: [...] }. The old single list is the starting point for each.
  const sitesAll = () => { let j; try { j = JSON.parse(fs.readFileSync(sitesFile, 'utf8')); } catch { j = {}; } return Array.isArray(j) ? { _: j } : j; };
  const sitesRead = (b, p) => { const a = sitesAll(); return a[b] || startSites(b, p, a._ || SITE_SEED); };
  const sitesWrite = (b, l) => { const a = sitesAll(); a[b] = l; fs.writeFileSync(sitesFile, JSON.stringify(a, null, 2)); return l; };
  /** First look at a browser: the sites you visit most in it (its "Top Sites" file), then the old shared ones. */
  function startSites(b, p, base) {
    const out = []; const seen = new Set(); const add = (url, name) => {
      try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) return; const h = u.hostname.replace(/^www\./, ''); if (seen.has(h) || out.length >= 9) return; seen.add(h); out.push({ url: u.origin + '/', name: String(name || h.split('.')[0]).slice(0, 24) }); } catch {}
    };
    try {
      const B = BRW.find((x) => x.id === b); const f = path.join(profDir(B, p), 'Top Sites');
      const tmp = path.join(require('os').tmpdir(), `pd-top-${b}.db`); fs.copyFileSync(f, tmp); // the browser keeps it locked while open
      const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(tmp, { readOnly: true });
      for (const r of db.prepare('SELECT url, title FROM top_sites ORDER BY url_rank LIMIT 12').all()) add(r.url, String(r.title || '').split(/ [-|–·] /)[0].trim() || null);
      db.close(); fs.rmSync(tmp, { force: true });
    } catch {}
    for (const x of base) add(x.url, x.name);
    return out;
  }
  /** A site's own icon (favicon), fetched once on the PC and kept as a small picture. */
  async function favicon(url) {
    try {
      const u = new URL(url); if (/^(localhost|127\.)/.test(u.hostname)) return null;
      // the site's own icon, or Google's icon service when the site has none at the usual place
      for (const src of [`${u.origin}/favicon.ico`, `https://www.google.com/s2/favicons?sz=64&domain=${u.hostname}`]) {
        const r = await fetch(src, { signal: AbortSignal.timeout(5000), redirect: 'follow' });
        const type = r.headers.get('content-type') || '';
        if (!r.ok || !/image/.test(type)) continue;
        const buf = Buffer.from(await r.arrayBuffer()); if (buf.length > 60000 || buf.length < 50) continue;
        return `data:${type};base64,${buf.toString('base64')}`;
      }
      return null;
    } catch { return null; }
  }
  /** Read one of the browser's own database files. It keeps them locked, so this reads a copy (plus its recent changes). */
  function readCopy(file, name, fn) {
    const { DatabaseSync } = require('node:sqlite'); const tmp = path.join(require('os').tmpdir(), `pd-${name}.db`);
    fs.copyFileSync(file, tmp); try { fs.copyFileSync(file + '-wal', tmp + '-wal'); } catch { try { fs.unlinkSync(tmp + '-wal'); } catch {} }
    const db = new DatabaseSync(tmp, { readOnly: true });
    try { return fn(db); } finally { db.close(); }
  }
  /** Profiles to look in: the chosen one first, then the browser's others (a site may only be used in one). */
  const profOrder = (b, p) => [...new Set([path.basename(String(p || 'Default')), ...profiles(b).map((x) => x.dir)])];
  /**
   * The icons the browser itself shows (its "Favicons" file), as Map(address -> data: URL). A site's address
   * matches any of its pages; a page's address matches itself first. Local and signed-in sites work too, and
   * nothing goes over the internet.
   */
  function browserFavicons(b, p, urls) {
    const out = new Map(); const left = new Set(urls.filter(Boolean));
    for (const dir of profOrder(b, p)) {
      const f = path.join(b.dir, dir, 'Favicons'); if (!left.size) break; if (!fs.existsSync(f)) continue;
      try {
        readCopy(f, `fav-${b.id}`, (db) => {
          // the sharpest picture up to 64 px (bigger ones are just bigger files)
          const q = db.prepare('SELECT b.image_data d FROM icon_mapping m JOIN favicon_bitmaps b ON b.icon_id = m.icon_id WHERE m.page_url = ? OR m.page_url LIKE ? ORDER BY m.page_url = ? DESC, b.width > 64, b.width DESC LIMIT 1');
          for (const u of [...left]) {
            let origin; try { origin = new URL(u).origin; } catch { left.delete(u); continue; }
            const r = q.get(u, origin + '/%', u);
            if (r?.d?.length) { out.set(u, 'data:image/png;base64,' + Buffer.from(r.d).toString('base64')); left.delete(u); }
          }
        });
      } catch { /* that profile's file is busy or missing: try the next */ }
    }
    return out;
  }
  /** Open tabs come with their title only: the browser history gives each title's address, then its icon. Kept per title. */
  const tabIcon = new Map(); let tabIconAt = 0;
  const tabKey = (b, title) => b.id + '|' + String(title).replace(/^\(\d+\)\s*/, ''); // "(92) WhatsApp" = "(93) WhatsApp"
  function tabIcons(b, p, list) {
    if (!Array.isArray(list)) return list;
    const need = [...new Set(list.filter((t) => t.t && !tabIcon.has(tabKey(b, t.t))).map((t) => t.t))];
    if (need.length && Date.now() - tabIconAt > 15000) { // a new tab: look once (copying the history file costs a moment)
      tabIconAt = Date.now(); const urls = new Map();
      for (const dir of profOrder(b, p)) {
        const f = path.join(b.dir, dir, 'History'); if (!fs.existsSync(f) || urls.size === need.length) continue;
        try {
          readCopy(f, `tabs-${b.id}`, (db) => {
            const q = db.prepare("SELECT url FROM urls WHERE title = ? OR title = ? OR title LIKE '(%) ' || ? ORDER BY last_visit_time DESC LIMIT 1");
            for (const t of need) { if (urls.has(t)) continue; const s = t.replace(/^\(\d+\)\s*/, ''); const r = q.get(t, s, s); if (r) urls.set(t, r.url); }
          });
        } catch { /* busy: next profile */ }
      }
      const icons = browserFavicons(b, p, [...new Set(urls.values())]);
      if (tabIcon.size > 500) tabIcon.clear();
      for (const t of need) tabIcon.set(tabKey(b, t), icons.get(urls.get(t)) || '');
    }
    for (const t of list) { const ic = tabIcon.get(tabKey(b, t.t)); if (ic) t.icon = ic; }
    return list;
  }
  function cleanUrl(s) {
    s = String(s || '').trim(); if (!s) throw new Error('Type an address');
    if (/^https?:\/\//i.test(s)) return new URL(s).href;
    if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(s) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(s)) return new URL((/^(localhost|\d+\.\d+\.\d+\.\d+)/i.test(s) ? 'http://' : 'https://') + s).href;
    return null; // not an address: search for it
  }
  // ---- each browser: profiles, open tabs, bookmarks, downloads
  const BRW = [
    { id: 'chrome', name: 'Chrome', dir: 'Google/Chrome/User Data' },
    { id: 'msedge', name: 'Edge', dir: 'Microsoft/Edge/User Data' },
    { id: 'brave', name: 'Brave', dir: 'BraveSoftware/Brave-Browser/User Data' },
    { id: 'vivaldi', name: 'Vivaldi', dir: 'Vivaldi/User Data' },
  ].map((b) => ({ ...b, dir: path.join(process.env.LOCALAPPDATA || '', b.dir) }));
  const brw = (id) => { const b = BRW.find((x) => x.id === id); if (!b) throw new Error('Unknown browser'); return b; };
  function profiles(b) {
    try {
      const ls = JSON.parse(fs.readFileSync(path.join(b.dir, 'Local State'), 'utf8')).profile || {};
      return Object.entries(ls.info_cache || {}).map(([dir, v]) => ({ dir, name: v.name || dir, last: v.active_time || 0 }))
        .filter((p) => fs.existsSync(path.join(b.dir, p.dir))).sort((x, y) => y.last - x.last).map(({ dir, name }) => ({ dir, name }));
    } catch { return [{ dir: 'Default', name: 'Default' }]; }
  }
  const profDir = (b, p) => { const d = path.join(b.dir, path.basename(String(p || 'Default'))); if (!fs.existsSync(d)) throw new Error('Profile not found'); return d; };
  const profArg = (p) => (p ? `--profile-directory="${path.basename(String(p)).replace(/"/g, '')}"` : '');
  const tabsScript = path.join(__dirname, 'platform', 'browser-tabs.ps1');
  const tabsRun = (args) => new Promise((res, rej) => execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tabsScript, ...args],
    { windowsHide: true, timeout: 15000, maxBuffer: 4 << 20 }, (e, out, err) => (e ? rej(new Error(String(err || e.message).split(/\r?\n/)[0].slice(0, 120))) : res(JSON.parse(String(out).trim() || '[]')))));
  /** Bookmarks: the normal file plus Chrome's signed-in "account" file, as a small folder tree. */
  function bookmarks(b, p) {
    const dir = profDir(b, p); let n = 0;
    const walk = (x) => {
      if (++n > 3000) return null;
      if (x.type === 'url') return { n: x.name || x.url, u: x.url };
      const c = (x.children || []).map(walk).filter(Boolean);
      return c.length ? { n: x.name, c } : null;
    };
    const roots = [];
    for (const f of ['AccountBookmarks', 'Bookmarks']) {
      let j; try { j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { continue; }
      for (const k of ['bookmark_bar', 'other', 'synced']) { const r = j.roots?.[k] && walk(j.roots[k]); if (r) roots.push(r); }
    }
    // Same folder in both files (e.g. two "Bookmarks bar"): join them.
    const out = [];
    for (const r of roots) { const same = out.find((o) => o.n === r.n); if (same) same.c.push(...r.c); else out.push(r); }
    return out;
  }
  /** Downloads from the browser's history file (read from a copy, since the browser keeps it open). */
  const chromeTime = (t) => (t ? Math.round(Number(t) / 1000 - 11644473600000) : 0);
  function downloads(b, p) {
    const { DatabaseSync } = require('node:sqlite');
    const src = path.join(profDir(b, p), 'History'); const tmp = path.join(require('os').tmpdir(), `pd-hist-${b.id}.db`);
    fs.copyFileSync(src, tmp); try { fs.copyFileSync(src + '-wal', tmp + '-wal'); } catch { try { fs.unlinkSync(tmp + '-wal'); } catch {} }
    const db = new DatabaseSync(tmp, { readOnly: true });
    try {
      const q = db.prepare('SELECT id, target_path, current_path, state, received_bytes, total_bytes, start_time, end_time, danger_type FROM downloads ORDER BY start_time DESC LIMIT 25'); q.setReadBigInts(true); // browser times are bigger than JavaScript numbers
      return q.all().map((d) => {
        let recv = Number(d.received_bytes); const live = Number(d.state) === 0;
        if (live) try { recv = fs.statSync(d.current_path).size; } catch {}
        return {
          id: Number(d.id), name: path.basename(d.target_path || d.current_path || '?'), recv, total: Number(d.total_bytes),
          // 0 downloading, 1 done, 2 cancelled, 4 stopped
          state: Number(d.state), start: chromeTime(d.start_time), end: chromeTime(d.end_time), there: Number(d.state) === 1 ? fs.existsSync(d.target_path) : false,
        };
      });
    } finally { db.close(); }
  }
  function downloadPath(b, p, id) {
    const { DatabaseSync } = require('node:sqlite');
    const tmp = path.join(require('os').tmpdir(), `pd-hist-${b.id}.db`);
    const db = new DatabaseSync(tmp, { readOnly: true });
    try { const r = db.prepare('SELECT target_path FROM downloads WHERE id = ?').get(Number(id) || 0); if (!r) throw new Error('Download not found'); return r.target_path; } finally { db.close(); }
  }

  let appsCache = null; let appsAt = 0; // Start menu apps with icons (also used by the apps page)
  const BRW_APP = { chrome: 'Google Chrome', msedge: 'Microsoft Edge', brave: 'Brave', vivaldi: 'Vivaldi' };
  let brwIcons = null; let brwIconsBusy = false;
  /** Each browser's own app icon, taken from the Start menu app list (loaded once, in the background). */
  function browserIcons() {
    if (!brwIcons && !brwIconsBusy) {
      brwIconsBusy = true;
      (appsCache ? Promise.resolve(appsCache) : bg.call('apps').then((l) => { appsCache = l; appsAt = Date.now(); return l; }))
        .then((l) => { brwIcons = Object.fromEntries(Object.entries(BRW_APP).map(([id, n]) => [id, (l.find((a) => a.name === n) || {}).icon || ''])); })
        .catch(() => {}).finally(() => { brwIconsBusy = false; });
    }
    return brwIcons || {};
  }

  async function webOp(m) {
    switch (m.op) {
      case 'webbrowsers': {
        const open = await hub.call('brwins').catch(() => []);
        return BRW.filter((b) => fs.existsSync(b.dir)).map((b) => ({ id: b.id, name: b.name, on: [].concat(open || []).includes(b.id), profiles: profiles(b), icon: browserIcons()[b.id] || '' }));
      }
      case 'weblaunch': await openTarget(brw(m.b).id, profArg(m.p)); return { ok: true };
      case 'webtabs': { // Chrome adds " - Part of group X" to grouped tabs' titles: not part of the page's name
        const l = await tabsRun(['list', brw(m.b).id]); if (Array.isArray(l)) for (const t of l) t.t = String(t.t || '').replace(/ - Part of group .*$/, '');
        return tabIcons(brw(m.b), m.p, l);
      }
      case 'webtabgo': return tabsRun(['select', brw(m.b).id, String(Number(m.w)), String(Number(m.i))]);
      case 'webtabx': return tabsRun(['close', brw(m.b).id, String(Number(m.w)), String(Number(m.i))]);
      case 'webbm': return bookmarks(brw(m.b), m.p);
      case 'webdl': return downloads(brw(m.b), m.p);
      case 'webdlopen': {
        const f = downloadPath(brw(m.b), m.p, m.id); if (!fs.existsSync(f)) throw new Error('The file is no longer there');
        if (m.folder) execFile('explorer.exe', [`/select,"${f.replace(/"/g, '')}"`], { windowsHide: false, windowsVerbatimArguments: true }, () => {}); // path must be quoted after the comma, not the whole switch else await openTarget(f);
        return { ok: true };
      }
      case 'webports': return listeningServers();
      case 'webopen': {
        const url = cleanUrl(m.url) || 'https://www.google.com/search?q=' + encodeURIComponent(String(m.url).slice(0, 300));
        // Open it in the browser you use (the Windows default may be another one, e.g. Edge).
        if (m.b) { await openTarget(brw(m.b).id, `${profArg(m.p)} "${url.replace(/"/g, '%22')}"`.trim()); return { url }; }
        const w = await browserWin().catch(() => null);
        let exe = w && String(w.app).toLowerCase();
        if (!exe) { const tl = await run('tasklist', ['/fo', 'csv', '/nh']); exe = BROWSERS.find((b) => tl.toLowerCase().includes(`"${b}.exe"`)); }
        if (exe) await openTarget(exe, '"' + url.replace(/"/g, '%22') + '"'); else await openTarget(url);
        return { url };
      }
      case 'webtab': {
        const w = await browserWin(); if (!w) return null;
        const b = browserName[String(w.app).toLowerCase()] || w.app;
        return { hwnd: w.hwnd, browser: b, title: String(w.title).replace(/ [-–—] (Google Chrome|Microsoft​? Edge|Brave|Mozilla Firefox|Opera|Vivaldi|Arc)$/i, '').replace(/ and \d+ more pages?$/i, '').trim() };
      }
      case 'webkey': { // focus the browser, then press the keys there
        const keys = String(m.key || ''); const combos = parseShortcut(keys);
        const w = await browserWin(); if (!w) throw new Error('No browser window is open');
        await hub.call('focus', w.hwnd); await pause(180);
        for (const c of combos) await input.combo(c);
        if (m.text) { await pause(250); await input.text(String(m.text).slice(0, 200)); }
        return { ok: true };
      }
      case 'websites': { // the browser's own icons first (exact, local sites too); the internet only for a site it never showed
        const B = brw(m.b); const b = B.id; const list = sitesRead(b, m.p);
        const local = browserFavicons(B, m.p, list.map((x) => x.url));
        for (const x of list) if (local.has(x.url)) x.icon = local.get(x.url);
        const missing = list.filter((x) => !('icon' in x));
        if (missing.length) await Promise.all(missing.map(async (x) => { x.icon = await favicon(x.url); }));
        return sitesWrite(b, list);
      }
      case 'webadd': {
        const url = cleanUrl(m.url); if (!url) throw new Error('That is not a web address');
        const B = brw(m.b); const b = B.id; const list = sitesRead(b, m.p).filter((x) => x.url !== url);
        const name = String(m.name || '').trim().slice(0, 24) || new URL(url).hostname.replace(/^www\./, '').split('.')[0];
        list.push({ url, name, icon: browserFavicons(B, m.p, [url]).get(url) || await favicon(url) }); return sitesWrite(b, list);
      }
      case 'webdel': { const b = brw(m.b).id; return sitesWrite(b, sitesRead(b, m.p).filter((x) => x.url !== m.url)); }
    }
    return null;
  }

  // ---------------------------------------------------------------- files page (a file explorer)
  const psJson = (script) => new Promise((res) => execFile('powershell', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 15000, maxBuffer: 4 << 20 },
    (e, out) => { try { res(JSON.parse(String(out))); } catch { res(null); } }));
  let fsPlaces = null; let fsDrivesAt = 0; let fsDrives = []; let fsHomeBusy = null;
  /** Your own folders (they may live in OneDrive) and every drive with its name and free space. One read at a time: callers share it. */
  const fsHome = () => fsHomeBusy || (fsHomeBusy = fsHomeRead().finally(() => { fsHomeBusy = null; }));
  async function fsHomeRead() {
    // folders and drives are two separate PowerShell reads: run them side by side
    await Promise.all([!fsPlaces && fsPlacesRead(), Date.now() - fsDrivesAt > 30000 && fsDrivesRead()]);
    // Recent files: Windows keeps a shortcut for each one you opened
    const rdir = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Recent'); let recent = [];
    try {
      recent = fs.readdirSync(rdir).filter((n) => /\.lnk$/i.test(n)).map((n) => { const p = path.join(rdir, n); return { name: n.slice(0, -4), path: p, m: fs.statSync(p).mtimeMs }; })
        .sort((a, b) => b.m - a.m).slice(0, 20);
    } catch { /* none */ }
    return { places: fsPlaces, drives: fsDrives, recent };
  }
  async function fsPlacesRead() {
    const k = await psJson(`$s=(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders');
      @{desktop=[Environment]::GetFolderPath('Desktop'); downloads=$s.'{374DE290-123F-4565-9164-39C4925E467B}'; documents=[Environment]::GetFolderPath('MyDocuments');
        pictures=[Environment]::GetFolderPath('MyPictures'); music=[Environment]::GetFolderPath('MyMusic'); videos=[Environment]::GetFolderPath('MyVideos'); home=$env:USERPROFILE} | ConvertTo-Json -Compress`) || {};
    fsPlaces = ['desktop', 'downloads', 'documents', 'pictures', 'music', 'videos', 'home'].filter((n) => k[n] && fs.existsSync(k[n])).map((n) => ({ id: n, name: n === 'home' ? require('os').userInfo().username : n[0].toUpperCase() + n.slice(1), path: k[n] }));
  }
  async function fsDrivesRead() {
    const d = await psJson("@(Get-CimInstance Win32_LogicalDisk | % { @{ id=$_.DeviceID; label=$_.VolumeName; type=$_.DriveType; size=[double]$_.Size; free=[double]$_.FreeSpace } }) | ConvertTo-Json -Compress");
    if (d) { fsDrives = [].concat(d).filter((x) => x.size > 0).map((x) => ({ path: x.id + '\\', name: `${x.label || (x.type === 2 ? 'USB Drive' : x.type === 4 ? 'Network' : 'Local Disk')} (${x.id})`, size: x.size, free: x.free })); fsDrivesAt = Date.now(); }
  }
  const fsAbs = (p) => { p = String(p || ''); if (!/^[a-z]:\\/i.test(p) && !/^\\\\/.test(p)) throw new Error('Not a full path'); return path.normalize(p); };
  /** Names Windows marks hidden (Explorer hides them too). */
  const hiddenIn = (dir) => new Promise((res) => execFile('cmd.exe', ['/d', '/c', 'dir', '/a:h', '/b', dir], { windowsHide: true, timeout: 5000, maxBuffer: 4 << 20 },
    (e, out) => res(new Set(String(out || '').split(/\r?\n/).filter(Boolean)))));
  async function fsList(dir) {
    const [ents, hid] = await Promise.all([fs.promises.readdir(dir, { withFileTypes: true }), hiddenIn(dir)]);
    const items = [];
    for (const e of ents.slice(0, 3000)) {
      if (hid.has(e.name) || /^(desktop\.ini|thumbs\.db|\$recycle\.bin)$/i.test(e.name)) continue;
      const p = path.join(dir, e.name); let st = null;
      try { st = await fs.promises.stat(p); } catch { /* locked or gone */ }
      const d = st ? st.isDirectory() : e.isDirectory();
      items.push({ n: e.name, d, s: d ? 0 : st?.size || 0, m: st ? Math.round(st.mtimeMs) : 0 });
    }
    return { path: dir, items, more: ents.length > 3000 };
  }
  /** Places we never change from the phone: drive roots and Windows' own folders. */
  function fsGuard(p) {
    const n = p.replace(/[\\]+$/, '').toLowerCase(); const win = (process.env.SystemRoot || 'C:\\Windows').toLowerCase();
    const bad = [win, 'c:\\program files', 'c:\\program files (x86)', 'c:\\programdata', 'c:\\users', 'c:\\$recycle.bin', 'c:\\system volume information', 'c:\\recovery', 'c:\\boot'];
    if (/^[a-z]:$/.test(n) || bad.some((b) => n === b || n.startsWith(b + '\\') && b !== 'c:\\users')) throw new Error('That is a Windows folder: change it on the PC');
    if (/^c:\\users\\[^\\]+$/.test(n)) throw new Error('That is a user folder: change it on the PC');
    return p;
  }
  /** Adding things inside a folder: fine anywhere except Windows' own folders (a drive's top level is fine). */
  const fsGuardIn = (d) => (/^[a-z]:\\?$/i.test(d) || /^c:\\users\\[^\\]+\\?$/i.test(d) ? d : fsGuard(d));
  const fsName = (n) => { n = String(n || '').trim(); if (!n || /[\\/:*?"<>|]/.test(n) || /^\.+$/.test(n)) throw new Error('A name can\'t have \\ / : * ? " < > |'); return n.slice(0, 200); };
  /** "file.txt" already there? use "file (2).txt", like Explorer. */
  function fsFree(dir, name) {
    if (!fs.existsSync(path.join(dir, name))) return path.join(dir, name);
    const ext = path.extname(name); const base = name.slice(0, name.length - ext.length);
    for (let i = 2; i < 1000; i++) { const c = path.join(dir, `${base} (${i})${ext}`); if (!fs.existsSync(c)) return c; }
    throw new Error('Too many copies');
  }
  /** Search by name below a folder, for up to 8 seconds; skips folders full of tool files. */
  async function fsSearch(dir, q) {
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean); if (!words.length) return [];
    const out = []; const end = Date.now() + 8000; const queue = [dir]; let partial = false;
    while (queue.length && out.length < 200) {
      if (Date.now() > end) { partial = true; break; }
      const d = queue.shift(); let ents;
      try { ents = await fs.promises.readdir(d, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (/^(node_modules|\.git|\$recycle\.bin|system volume information|appdata|windows)$/i.test(e.name)) continue;
        const p = path.join(d, e.name); const ln = e.name.toLowerCase();
        if (words.every((w) => ln.includes(w))) out.push({ n: e.name, d: e.isDirectory(), dir: d });
        if (e.isDirectory()) queue.push(p);
      }
    }
    return { items: out, partial };
  }
  async function fsOp(m) {
    switch (m.op) {
      case 'fsget': { const p = fsAbs(m.path); if (!fs.statSync(p).isFile()) throw new Error('Only files can be sent to the phone'); return { k: require('./files-transfer').makeTicket('get', p), name: path.basename(p) }; }
      case 'fsput': { const d = fsGuardIn(fsAbs(m.path)); if (!fs.statSync(d).isDirectory()) throw new Error('Open a folder first'); return { k: require('./files-transfer').makeTicket('put', d) }; }
      case 'fssearch': return fsSearch(fsAbs(m.path), m.q);
      case 'fsopenwith': execFile('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', fsAbs(m.path)], { windowsHide: false }, () => {}); return { ok: true };
      case 'fscopypath': { // put the path on the PC's clipboard
        const p = fsAbs(m.path);
        await new Promise((res) => { const c = require('child_process').spawn('clip.exe', [], { windowsHide: true }); c.on('close', res); c.on('error', res); c.stdin.end(Buffer.from('\ufeff' + p, 'utf16le')); });
        return { ok: true };
      }
      case 'fsmkdir': { const dir = fsGuardIn(fsAbs(m.path)); const p = fsFree(dir, fsName(m.name || 'New folder')); await fs.promises.mkdir(p); return { path: p }; }
      case 'fsrename': {
        const p = fsGuard(fsAbs(m.path)); const to = path.join(path.dirname(p), fsName(m.name));
        if (to.toLowerCase() !== p.toLowerCase() && fs.existsSync(to)) throw new Error('Something with that name is already there');
        await fs.promises.rename(p, to); return { path: to };
      }
      case 'fsdelete': { // to the Recycle Bin, never gone for good
        const p = fsGuard(fsAbs(m.path)); const isDir = fs.statSync(p).isDirectory();
        const ps = `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::${isDir ? 'DeleteDirectory' : 'DeleteFile'}($env:PD_PATH, 'OnlyErrorDialogs', 'SendToRecycleBin')`;
        await new Promise((res, rej) => execFile('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 60000, env: { ...process.env, PD_PATH: p } }, (e, o, err) => (e ? rej(new Error(String(err || e.message).split(/\r?\n/)[0])) : res())));
        return { ok: true };
      }
      case 'fspaste': { // copy or move into a folder; a name already there gets " (2)"
        const dir = fsGuardIn(fsAbs(m.path)); const done = [];
        if (!fs.statSync(dir).isDirectory()) throw new Error('Paste into a folder');
        for (const src0 of [].concat(m.paths || []).slice(0, 50)) {
          const src = fsAbs(src0); if (m.cut) fsGuard(src);
          if ((dir + '\\').toLowerCase().startsWith(src.toLowerCase() + '\\')) throw new Error("Can't put a folder inside itself");
          const same = path.dirname(src).toLowerCase() === dir.toLowerCase();
          if (m.cut && same) continue; // moving to where it already is
          const to = fsFree(dir, path.basename(src));
          if (m.cut) {
            try { await fs.promises.rename(src, to); } catch (e) {
              if (e.code !== 'EXDEV') throw e; // another drive: copy, then remove the original
              await fs.promises.cp(src, to, { recursive: true, errorOnExist: true }); await fs.promises.rm(src, { recursive: true });
            }
          } else await fs.promises.cp(src, to, { recursive: true, errorOnExist: true });
          done.push(to);
        }
        return { done };
      }
      case 'fshome': return fsHome();
      case 'fsls': return fsList(fsAbs(m.path));
      case 'fsopen': { const p = fsAbs(m.path); if (!fs.existsSync(p)) throw new Error('It is no longer there'); await openTarget(p); return { ok: true }; }
      case 'fsexplore': { // show it in Explorer on the PC (selected, if it is a file)
        const p = fsAbs(m.path);
        if (m.select) execFile('explorer.exe', [`/select,"${p.replace(/"/g, '')}"`], { windowsVerbatimArguments: true }, () => {}); else await openTarget(p);
        return { ok: true };
      }
      case 'fsicons': { // icons (or picture previews) for up to 12 files at a time
        const list = [].concat(m.paths || []).slice(0, 12).map((p) => Buffer.from(fsAbs(p), 'utf8').toString('base64'));
        if (!list.length) return [];
        return hub.call('ficons', Math.min(128, Math.max(16, Number(m.size) || 32)), m.preview ? 1 : 0, ...list);
      }
    }
    throw new Error('Unknown files op');
  }

  const wsFile = path.join(store.dataDir, 'workspaces.json');
  const wsRead = () => { try { return JSON.parse(fs.readFileSync(wsFile, 'utf8')); } catch { return []; } };
  const wsWrite = (l) => fs.writeFileSync(wsFile, JSON.stringify(l, null, 2));
  const wsName = (n) => { const s = String(n || '').trim().slice(0, 30); if (!s) throw new Error('Give the workspace a name'); return s; };
  async function wsOp(m) {
    const list = wsRead();
    const names = () => list.map((w) => ({ name: w.name, count: w.wins.length }));
    switch (m.op) {
      case 'ws': return names();
      case 'wssave': {
        const name = wsName(m.name);
        const wins = (await hub.call('windows')).filter((w) => w.mon).map(({ app, title, mon, x, y, w, h, max, min }) => ({ app, title, mon, x, y, w, h, max, min }));
        const i = list.findIndex((w) => w.name === name);
        const desk = ((await desktops()).find((d) => d.cur) || {}).id; // a workspace remembers its desktop
        if (i >= 0) Object.assign(list[i], { wins, desk }); else list.push({ name, wins, desk });
        wsWrite(list);
        return { list: names(), message: `saved ${wins.length} windows as "${name}"` };
      }
      case 'wsdel': { wsWrite(list.filter((w) => w.name !== m.name)); return { list: names().filter((w) => w.name !== m.name), message: 'deleted' }; }
      case 'wsrename': {
        const w = list.find((x) => x.name === m.name); const to = wsName(m.to);
        if (w) w.name = to; wsWrite(list); return { list: names(), message: 'renamed' };
      }
      case 'wsload': {
        const ws = list.find((w) => w.name === m.name);
        if (!ws) throw new Error('Workspace not found');
        const mons = (await screens()).map((x) => x.dev);
        if (ws.desk) { // go to its desktop first, so its windows can be found and placed
          const dl = await desktops(); const i = dl.findIndex((d) => d.id === ws.desk);
          if (i >= 0 && !dl[i].cur) { await vdSwitch(i); await pause(600); }
        }
        const open = await hub.call('windows'); const used = new Set();
        let placed = 0; let missing = 0;
        for (const s of ws.wins) {
          const same = open.filter((w) => w.app === s.app && !used.has(w.hwnd));
          const w = same.find((x) => x.title === s.title) || same[0];
          if (!w || !mons.includes(s.mon)) { missing++; continue; }
          used.add(w.hwnd);
          if (s.min) { await hub.call('min', w.hwnd); placed++; continue; }
          if (s.max) { if (w.mon !== s.mon) await hub.call('tomon', w.hwnd, s.mon); if (!w.max || w.min) await hub.call('max', w.hwnd); }
          else await hub.call('setrect', w.hwnd, s.x, s.y, s.w, s.h);
          placed++;
        }
        return { list: names(), message: `"${ws.name}": ${placed} windows placed` + (missing ? ` · ${missing} not open` : '') };
      }
    }
    return null;
  }

  /** Display extras: screen thumbnails and screenshots (reading only), night light, keep awake, lock, dark mode. */
  async function dispOp(m) {
    const box = async (dev) => {
      const mo = (await screens()).find((x) => x.dev === dev);
      if (!mo) throw new Error('Unknown screen');
      return [mo.x, mo.y, mo.w, mo.h];
    };
    if (/^ws/.test(m.op)) return wsOp(m);
    if (/^web/.test(m.op)) return webOp(m);
    if (/^fs/.test(m.op)) return fsOp(m);
    if (/^focus/.test(m.op)) return focus.op(m);
    if (/^power/.test(m.op)) return power.op(m);
    if (/^quick/.test(m.op)) return quick.op(m);
    if (/^docker/.test(m.op)) return docker.op(m);
    if (m.op === 'pcnow') return watch.now();
    if (m.op === 'sharestop') return watch.stopShare();
    if (/^game/.test(m.op)) return games.op(m);
    if (m.op === 'kill') return endProcess(m.name);
    if (m.op === 'sysinfo') {
      const run = (cmd, args, ms) => new Promise((res) => execFile(cmd, args, { windowsHide: true, timeout: ms }, (e, out) => res(e ? '' : String(out))));
      // its own PowerShell, so the slow parts (about 8 s) never hold up the live numbers
      const [raw, g] = await Promise.all([run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'platform', 'sysinfo.ps1')], 40000), new Promise((res) => execFile('nvidia-smi', ['--query-gpu=driver_version,power.draw,clocks.gr,clocks.max.gr,pstate', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 4000 }, (e, out) => res(e ? null : String(out).split('\n')[0].split(',').map((x) => x.trim()))))]);
      let info; try { info = JSON.parse(raw); } catch { throw new Error('Could not read the PC details'); }
      if (g && g.length === 5) info.gpu = { driver: g[0], watts: +g[1], mhz: +g[2], mhzMax: +g[3], state: g[4] };
      return info;
    }
    if (m.op === 'vd') return desktops();
    const guid = (g) => { if (!/^\{[0-9A-F-]{36}\}$/i.test(String(g))) throw new Error('Unknown desktop'); return g; };
    if (m.op === 'vdname') {
      const name = String(m.name || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
      if (!name) throw new Error('Give it a name');
      await hub.call('vdname', guid(m.id), name); return desktops();
    }
    if (m.op === 'vdwins') return hub.call('vdwins', guid(m.id));
    if (m.op === 'vdmove') { await hub.call('vdmove', Number(m.hwnd) || 0, guid(m.id)); return desktops(); }
    if (m.op === 'vdgo' || m.op === 'vdnew' || m.op === 'vdclose') {
      const W = [VK.ctrl, VK.win];
      if (m.op === 'vdnew') await input.combo([...W, VK.d]);
      else if (m.op === 'vdclose') await input.combo([...W, VK.f4]);
      else await vdSwitch(m.i | 0);
      await pause(600); monitors = null;
      return desktops();
    }
    switch (m.op) {
      case 'thumbs': {
        const thumbs = {};
        for (const mo of await screens()) { try { thumbs[mo.dev] = await hub.call('thumb', mo.x, mo.y, mo.w, mo.h); } catch { /* a screen going to sleep */ } }
        return { thumbs, state: await hub.call('dstate') };
      }
      case 'shot': return hub.call('shot', ...(await box(String(m.dev || ''))));
      case 'live': return hub.call('live', ...(await box(String(m.dev || ''))));
      case 'stream': { const [x, y, w, h] = await box(String(m.dev || '')); return stream.makeTicket({ x, y, w, h }); }
      case 'state': return hub.call('dstate');
      case 'night': case 'dark': case 'awake': case 'gray': case 'dnd': case 'hdr': return hub.call(m.op, m.on ? 1 : 0);
      case 'project': {
        const to = { laptop: 'internal', duplicate: 'clone', extend: 'extend', other: 'external' }[m.mode];
        if (!to) throw new Error('Unknown mode');
        await hub.call('project', to);
        monitors = null; // the screens change; re-read them
        return { mode: m.mode };
      }
      case 'modes': case 'setmode': {
        // resolution and refresh: the laptop panel; a PC with no laptop panel uses its main screen
        const scr = await screens(); const lap = scr.find((x) => x.laptop) || scr.find((x) => x.primary);
        if (!lap) throw new Error('No screen found');
        if (m.op === 'modes') return hub.call('modes', lap.dev);
        const [w, h, hz] = [m.w, m.h, m.hz].map((v) => Math.round(Number(v)));
        if (!(w >= 640 && h >= 480 && hz >= 24 && hz <= 500)) throw new Error('Bad mode');
        const out = await hub.call('setmode', lap.dev, w, h, hz);
        monitors = null;
        return out;
      }
      case 'screensoff': return hub.call('screensoff');
      case 'wake': return hub.call('wake');
      case 'wallnext': return hub.call('wallnext');
      case 'lock': return hub.call('lock');
      case 'scale': return hub.call('scale');
      default: throw new Error('Unknown display action');
    }
  }

  /** App launcher: Start menu apps (with icons); the pinned layout (folders + single apps) and recent live in apps.json. */
  const appsFile = path.join(store.dataDir, 'apps.json');
  const appsData = () => { try { return { recent: [], ...JSON.parse(fs.readFileSync(appsFile, 'utf8')) }; } catch { return { recent: [] }; } };
  const appsSave = (d) => fs.writeFileSync(appsFile, JSON.stringify({ layout: d.layout, recent: d.recent, startStamp: d.startStamp }, null, 2));
  function cleanLayout(l) {
    if (!Array.isArray(l)) throw new Error('Bad layout');
    return l.slice(0, 100).map((x) => (x?.type === 'group'
      ? { type: 'group', name: String(x.name || 'folder').slice(0, 40), apps: (Array.isArray(x.apps) ? x.apps : []).map(String).slice(0, 100) }
      : { type: 'app', id: String(x?.id || '') })).filter((x) => x.type === 'group' || x.id);
  }
  // Follow Start: re-read the pins when Start's own file changes, then merge them into our folders.
  const START_BIN = path.join(process.env.LOCALAPPDATA || '', 'Packages', 'Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy', 'LocalState', 'start2.bin');
  const startStamp = () => { try { return fs.statSync(START_BIN).mtimeMs; } catch { return 0; } };
  async function startSync(d, apps) {
    const stamp = startStamp();
    if (!stamp || d.startStamp === stamp) return false;
    const norm = (s) => s.normalize('NFKC').toLowerCase();
    const ids = [];
    for (const p of await hub.call('startpins')) {
      const a = p.pkg ? apps.find((x) => x.id.toLowerCase() === p.pkg.toLowerCase()) : apps.find((x) => norm(x.name) === norm(p.lnk));
      if (a && !ids.includes(a.id)) ids.push(a.id);
    }
    if (!ids.length) return false;
    d.layout = mergeStart(d.layout || [], ids); d.startStamp = stamp; appsSave(d);
    return true;
  }
  async function appsOp(m) {
    const d = appsData();
    switch (m.op) {
      case 'list': {
        if (m.fresh || !appsCache || Date.now() - appsAt > 600_000) { appsCache = await hub.call('apps'); appsAt = Date.now(); }
        // first run: no folders yet; startSync below copies this PC's Start pins in their order (Windows doesn't tell folder names)
        if (!d.layout) d.layout = [];
        try { await startSync(d, appsCache); } catch (err) { console.error('start sync:', err.message); }
        return { apps: appsCache, layout: d.layout, recent: d.recent };
      }
      case 'sync': { // the phone asks every 15 s while the apps page is open; cheap unless Start changed
        if (!appsCache) return { changed: false };
        const changed = await startSync(d, appsCache);
        return { changed, layout: d.layout };
      }
      case 'launch': {
        const id = String(m.id || '');
        const app = (appsCache || []).find((a) => a.id === id);
        if (!app) throw new Error('Unknown app, tap refresh');
        d.recent = [id, ...d.recent.filter((x) => x !== id)].slice(0, 6); appsSave(d);
        // Already open? bring it to the front instead of starting a second copy.
        const exe = path.basename(id).replace(/\.exe$/i, '').toLowerCase();
        const w = (await hub.call('windows')).find((x) => x.app.toLowerCase() === exe || x.app.toLowerCase() === id.toLowerCase());
        if (w) { await hub.call('focus', w.hwnd); return { recent: d.recent, message: app.name + ' brought to front' }; }
        await hub.call('launch', Buffer.from(id).toString('base64'));
        return { recent: d.recent, message: 'opening ' + app.name };
      }
      case 'layout': d.layout = cleanLayout(m.layout); appsSave(d); return { layout: d.layout };
      default: throw new Error('Unknown apps action');
    }
  }

  async function spotifyOp(m) {
    switch (m.op) {
      case 'status': return spotify.status();
      case 'login': {
        spotify.loginUrl(); // validates the Client ID before opening a browser
        await openTarget(`http://127.0.0.1:${spotify.port}/spotify/login`);
        return { opened: true };
      }
      case 'logout': spotify.logout(); return spotify.status();
      case 'library': return { kind: m.kind, items: await spotify.library(m.kind, !!m.fresh) };
      case 'play': return spotify.play(String(m.uri || ''), !!m.shuffle);
      case 'like': return spotify.like();
      case 'now': return spotify.now();
      case 'queue': return spotify.queue();
      case 'tracks': return spotify.tracks(String(m.uri || ''), m.offset);
      case 'playTrack': return spotify.playTrack(String(m.uri || ''), String(m.track || ''), m.index);
      case 'control': return spotify.control(String(m.action || ''), m.arg);
      case 'devices': return spotify.deviceList();
      case 'transfer': return spotify.transfer(String(m.id || ''), m.play !== false);
      case 'volume': return spotify.volume(Number(m.level));
      default: throw new Error('Unknown Spotify action');
    }
  }

  /** Handles v2 messages. Returns false when the message is not ours. */
  async function handle(msg, ws, reply) {
    const done = (extra) => reply({ t: 'result', rid: msg.rid, ok: true, ...extra });
    switch (msg.t) {
      case 'watch':
        ws.topics = new Set((msg.topics || []).filter((t) => STREAMS[t]));
        updateTimers();
        if (ws.topics.has('media') && last.mediaKey) { last.mediaSig = null; pollMedia(true).catch(() => {}); }
        if (ws.topics.has('windows')) last.windows = null;
        if (ws.topics.has('sessions')) last.sessions = null;
        if (ws.topics.has('obs') && obs) { last.obs = null; obs.onState(obs.status()); }
        return true;
      case 'media': {
        const ops = ['play', 'pause', 'toggle', 'next', 'prev', 'seek', 'shuffle', 'repeat'];
        if (!ops.includes(msg.op)) throw new Error('Unknown media action');
        const arg = msg.arg !== undefined ? [Number(msg.arg)] : [];
        if (msg.idx !== undefined) {
          const app = /^[\w.!-]+$/.test(String(msg.app || '')) ? String(msg.app) : '-';
          await media.call('on', Math.max(0, Math.round(Number(msg.idx)) || 0), app, msg.op, ...arg);
        } else {
          await media.call(msg.op, ...arg);
        }
        setTimeout(() => pollMedia().catch(() => {}), 250);
        done();
        return true;
      }
      case 'appvol': {
        const name = String(msg.name || '').replace(/[^\w .-]/g, '');
        const list = msg.muted !== undefined
          ? await hub.call('appmute', msg.muted ? 1 : 0, name)
          : await hub.call('appvol', Math.round(Number(msg.level)), name);
        last.sessions = JSON.stringify(list.map((s) => [s.name, s.level, s.muted, s.active]));
        broadcast({ t: 'sessions', list });
        return true;
      }
      case 'screens': {
        const list = await screens(true);
        reply({ t: 'screens', list, rid: msg.rid });
        return true;
      }
      case 'bri': case 'con': {
        // Only the laptop panel: external screens' own controls (DDC/CI) are never touched.
        const isLaptop = msg.dev === 'laptop' || !!(monitors || []).find((mo) => mo.laptop && mo.dev === msg.dev);
        if (!isLaptop || msg.t !== 'bri') throw new Error('Only the laptop screen brightness can be changed');
        const target = 'laptop';
        const level = Math.max(0, Math.min(100, Math.round(Number(msg.level))));
        // A dial drag sends many levels; DDC/CI is slow, so only the newest waiting level is applied.
        const key = msg.t + '|' + target;
        const q = (briQueue[key] = briQueue[key] || { busy: false, next: null });
        q.next = level;
        if (q.busy) return true;
        q.busy = true;
        try {
          while (q.next !== null) {
            const lv = q.next; q.next = null;
            try {
              await hub.call(msg.t, lv, target);
              if (monitors) for (const mo of monitors) if (mo.dev === msg.dev || (target === 'laptop' && mo.laptop)) mo[msg.t] = lv;
              broadcast({ t: msg.t, dev: msg.dev, level: lv }, ws);
            } catch (err) {
              if (q.next === null) throw err;
            }
          }
        } finally { q.busy = false; }
        return true;
      }
      case 'win': {
        const out = await windowOp(msg);
        last.windows = null;
        setTimeout(() => poll('windows'), 300);
        done({ message: { home: `${out} windows · browser → laptop, code → other screen`, other: 'moved to the other screen', swap: 'screens swapped', minall: 'all windows minimized', close: 'asked the window to close · it may ask to save first', min: 'minimized' }[msg.op] || '' });
        return true;
      }
      case 'obs': {
        try {
          const data = msg.op === 'config' ? obs.configure({ url: msg.url, password: msg.password }) : await obs.op(msg.op, msg.arg);
          reply({ t: 'obsResult', op: msg.op, rid: msg.rid, ok: true, data });
          if (msg.op === 'config') obs.op('status').catch(() => {});
        } catch (err) {
          reply({ t: 'obsResult', op: msg.op, rid: msg.rid, ok: false, message: err.message });
        }
        return true;
      }
      case 'apps': {
        try { reply({ t: 'apps', op: msg.op, rid: msg.rid, ok: true, data: await appsOp(msg) }); }
        catch (err) { reply({ t: 'apps', op: msg.op, rid: msg.rid, ok: false, message: err.message }); }
        return true;
      }
      case 'pad': { // phone touchpad + keyboard; no reply, it is a stream of small events
        const clamp = (v, n) => Math.max(-n, Math.min(n, Math.round(Number(v) || 0)));
        const btn = ['l', 'r', 'm'].includes(msg.b) ? msg.b : 'l';
        const go = {
          move: () => input.move(clamp(msg.dx, 2000), clamp(msg.dy, 2000)),
          moveto: () => input.moveTo(clamp(msg.x, 30000), clamp(msg.y, 30000)),
          click: () => input.button(btn, 'click'),
          down: () => input.button(btn, 'down'),
          up: () => input.button(btn, 'up'),
          wheel: () => input.wheel(clamp(msg.n, 2400), !!msg.h),
          text: () => input.text(String(msg.text || '').slice(0, 500)),
          key: () => { const ks = String(msg.key || '').split('+').map((k) => VK[k]); if (ks.length && ks.every(Boolean)) return input.combo(ks); return null; },
        }[msg.op];
        if (go) go()?.catch?.((err) => reply({ t: 'error', message: err.message }));
        return true;
      }
      case 'disp': {
        try { reply({ t: 'disp', op: msg.op, rid: msg.rid, ok: true, data: await dispOp(msg) }); }
        catch (err) { reply({ t: 'disp', op: msg.op, rid: msg.rid, ok: false, message: err.message }); }
        return true;
      }
      case 'spotify': {
        try {
          const data = await spotifyOp(msg);
          reply({ t: 'spotify', op: msg.op, rid: msg.rid, ok: true, data });
        } catch (err) {
          if (err.status === 401 || /invalid_grant|refresh token|revoked/i.test(err.message)) console.error('[spotify-login]', err.message); // shows as a problem on the PC
          reply({ t: 'spotify', op: msg.op, rid: msg.rid, ok: false, message: err.message });
        }
        return true;
      }
      default: return false;
    }
  }

  function stop() { focus.stop(); power.stop(); quick.stop(); for (const k of Object.keys(timers)) { clearInterval(timers[k]); delete timers[k]; } hub.stop(); bg.stop(); media.stop(); if (obs) obs.close(); }

  return { handle, updateTimers, stop, call: (...a) => hub.call(...a), watchUpdate: () => { watch.update(); if (wss.clients.size && IS_WIN) fsHome().catch(() => {}); }, /* a phone is here: have the files page's places ready */ gameCover: (id, k, kind) => games.cover(id, k, kind),
    // settings › Game stores (PC only): the key / sign-in code stay on this PC
    gamesDb: () => games.db(), gamesEdit: (b) => games.edit(b),
    stores: { status: () => accounts.status(), loginUrl: accounts.epicLoginUrl,
      connect: async (s, v) => { const r = await accounts.connect(s, v); games.refresh(); return r; },
      disconnect: (s) => { accounts.disconnect(s); games.refresh(); } } };
}

module.exports = { mergeStart, createHub, desktops };
