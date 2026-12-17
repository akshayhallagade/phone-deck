'use strict';
/* Phone Deck — phone web app (Terminal design). Plain JS, no build step.
   Runs in Chrome or inside the Android app, which adds window.PhoneDeck. */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const LS = {
  get(k, d) { try { const v = localStorage.getItem('pd.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('pd.' + k, JSON.stringify(v)); },
  del(k) { localStorage.removeItem('pd.' + k); },
};
const native = window.PhoneDeck || null; // Android bridge
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const span = (cls, text) => el('span', cls, text);

const COLORS = ['#4ADE80', '#FACC15', '#F87171', '#67E8F9', '#C084FC', '#94A3B8'];
// Colors from the first version of the app map onto the new palette.
const OLD_COLORS = {
  '#2563eb': '#67E8F9', '#7c3aed': '#C084FC', '#db2777': '#C084FC', '#dc2626': '#F87171', '#ea580c': '#FACC15',
  '#ca8a04': '#FACC15', '#16a34a': '#4ADE80', '#0d9488': '#67E8F9', '#0891b2': '#67E8F9', '#475569': '#D7E5DB', '#1e2636': '#D7E5DB',
  '#60a5fa': '#67E8F9', '#fb923c': '#FACC15', '#f472b6': '#C084FC', '#d7e5db': '#D7E5DB',
};
const accentOf = (c) => OLD_COLORS[String(c || '').toLowerCase()] || c || '#D7E5DB';
const QUICK_ICONS = ['flask', 'play', 'bug', 'terminal', 'git', 'zap'];
const ICON_CHOICES = ['play', 'zap', 'flask', 'git', 'upload', 'download', 'save', 'terminal', 'code', 'search', 'bug', 'layers',
  'rocket', 'box', 'diff', 'list', 'folder', 'globe', 'bot', 'book', 'sidebar', 'split', 'back', 'arrow', 'undo', 'redo', 'check',
  'x', 'alert', 'cpu', 'clock', 'monitor', 'camera', 'clipboard', 'copy', 'lock', 'home', 'switch', 'smile', 'star', 'pin',
  'music', 'headphones', 'pause', 'prev', 'next', 'volume', 'volume-low', 'volume-x', 'mic-off', 'message', 'link', 'sun', 'sliders', 'wifi'];

const state = {
  token: LS.get('token', null),
  deck: null, settings: {}, actions: [], tileTypes: [], tiles: {},
  host: '', version: '',
  view: 'deck',
  page: LS.get('page', 0),
  editing: false,
  moveFrom: null,
  ws: null, connected: false, retry: 0, latency: null, pingAt: 0,
  pending: new Map(), // rid -> { el, onResult, button }
  focus: { app: '', title: '' }, switchedAt: 0, pageBeforeAuto: null,
  volume: null,
  prefs: {
    haptics: LS.get('haptics', true), showLabels: LS.get('showLabels', true), wakeLock: LS.get('wakeLock', true),
    autoSwitch: LS.get('autoSwitch', true), goBack: LS.get('goBack', true), landscape: LS.get('landscape', false),
    volume: LS.get('volume', true), switchDelay: LS.get('switchDelay', 400),
  },
};

let ridCounter = 0;
const newRid = () => 'r' + (++ridCounter) + '-' + Date.now();
const uid = () => Math.random().toString(36).slice(2, 10);
const hhmm = (d = new Date()) => d.toTimeString().slice(0, 5);

// ------------------------------------------------------------------ per-button stats (kept on this phone)
const stats = LS.get('stats', {});
const weekNo = () => Math.floor((Date.now() / 86400000 + 3) / 7);
function recordStat(id, patch) {
  const s = stats[id] || { w: weekNo(), n: 0 };
  if (s.w !== weekNo()) { s.w = weekNo(); s.n = 0; }
  if (patch.press) s.n++;
  if (patch.last) s.last = patch.last;
  stats[id] = s;
  LS.set('stats', stats);
}

// ================================================================== boot
function decorateIcons(root = document) {
  for (const e of root.querySelectorAll('[data-icon]')) {
    if (e.querySelector(':scope > svg')) continue;
    const svg = iconSvg(e.dataset.icon, Number(e.dataset.size) || 20);
    if (svg) e.prepend(svg);
  }
}

function boot() {
  decorateIcons();
  if (native) $('#fullscreenRow').hidden = true;
  else $('#scanBtn').hidden = true;
  const hashPin = /(?:^#|&)pin=(\d{6})/.exec(location.hash)?.[1];
  if (hashPin) history.replaceState(null, '', location.pathname);
  if (state.token) showApp();
  // Android app: one login per PC, shared by its home Wi-Fi and Tailscale addresses.
  else if (native?.sharedToken) {
    hello(location.host, 4000).then((j) => native.sharedToken(j.host)).catch(() => '').then((t) => {
      if (!t) return showPair(null, hashPin);
      state.token = t;
      LS.set('token', t);
      showApp();
    });
  } else showPair(null, hashPin);
  if ('serviceWorker' in navigator && window.isSecureContext && !native) navigator.serviceWorker.register('/sw.js').catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (state.token && !state.connected) connect();
      if (state.prefs.wakeLock) requestWakeLock();
    }
  });
  setInterval(ping, 5000);
  setInterval(updateStatus, 15000);
  applyPrefs();
}

function applyPrefs() {
  document.body.classList.toggle('land', !!state.prefs.landscape);
  $('#volRow').hidden = !state.prefs.volume;
}

// Android back button: close the topmost thing; return true if handled.
window.phoneDeckBack = () => {
  const open = document.querySelector('dialog[open]');
  if (open) { open.close(); return true; }
  if (!$('#macroPanel').hidden) { closeMacro(); return true; }
  if (!$('#editor').hidden) { closeEditor(); return true; }
  if (state.moveFrom !== null || state.editing) { state.editing = false; state.moveFrom = null; render(); return true; }
  if (!$('#output').hidden) { $('#output').hidden = true; return true; }
  if (state.view !== 'deck') { showView('deck'); return true; }
  return false;
};

// ================================================================== 01 pairing
let pairTarget = null; // { host, ip, os }

function showPair(error, pin) {
  $('#appScreen').hidden = true;
  $('#pairScreen').hidden = false;
  $('#pairError').textContent = error || '';
  setPin(pin || '');
  loadHello();
  discover();
  if (pin && pin.length === 6) setTimeout(() => $('#pairForm').requestSubmit(), 300);
  else if (!error) autoPair(); // tap and connect: your phone on Tailscale gets straight in; on Wi-Fi the pc shows Allow
}
/** On your own Tailscale account the PC lets this phone in without the PIN; anywhere else this just fails quietly. */
async function autoPair() {
  const name = LS.get('deviceName', guessDeviceName());
  try {
    let res = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auto: true, name }) });
    if (res.status === 202) { // Wi-Fi: waiting for "Allow" on the PC (up to 2 minutes)
      const { wait } = await res.json();
      $('#pairError').textContent = 'click allow on your pc… or type the pin';
      for (let i = 0; i < 60 && !$('#pairScreen').hidden; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        res = await fetch('/api/pair/wait?id=' + wait);
        if (res.status !== 202) break;
      }
      if (!res.ok) { $('#pairError').textContent = res.status === 403 ? '✗ denied on the pc' : ''; return; }
      $('#pairError').textContent = '';
    }
    if (!res.ok) return;
    const data = await res.json(); if (!data.token) return;
    state.token = data.token; LS.set('token', data.token); LS.set('deviceName', name); showApp();
  } catch { /* not reachable: the PIN screen stays */ }
}

function guessDeviceName() {
  const m = navigator.userAgent.match(/Android [\d.]+; ([^;)]+)/);
  return m ? m[1].replace(/ Build.*/, '').trim() : 'my phone';
}

async function hello(hostPort, timeout = 1500) {
  const r = await fetch(`http://${hostPort}/api/hello`, { signal: AbortSignal.timeout(timeout), cache: 'no-store' });
  const j = await r.json();
  if (j.app !== 'phone-deck') throw new Error('not phone deck');
  return j;
}

async function loadHello() {
  try {
    const j = await hello(location.host, 4000);
    pairTarget = { host: j.host, ip: location.hostname, os: j.os || 'Windows', version: j.version };
    $('#pairMeta').textContent = `phone-deck ${j.version} · first run`;
  } catch {
    pairTarget = { host: location.hostname, ip: location.hostname, os: '' };
  }
  renderFound();
  $('#pairSubmit').textContent = `connect to ${pairTarget.host.toUpperCase()} ⏎`;
}

let found = []; let scanning = false;
async function discover() {
  if (scanning || !/^\d+\.\d+\.\d+\.\d+$/.test(location.hostname) || /^127\./.test(location.hostname)) { renderFound(); return; }
  scanning = true;
  $('#rescanBtn').classList.add('spin');
  renderFound();
  const base = location.hostname.split('.').slice(0, 3).join('.') + '.';
  const port = location.port || '80';
  const ips = Array.from({ length: 254 }, (_, i) => base + (i + 1)).filter((ip) => ip !== location.hostname);
  const hits = [];
  for (let i = 0; i < ips.length; i += 48) {
    await Promise.all(ips.slice(i, i + 48).map((ip) => hello(`${ip}:${port}`, 1200)
      .then((j) => {
        // The PC itself (or one with two network cards) is listed once.
        if (j.host === pairTarget?.host || hits.some((h) => h.host === j.host)) return;
        hits.push({ ip, host: j.host, os: j.os || '' }); found = hits.slice(0, 6); renderFound();
      })
      .catch(() => {})));
  }
  found = hits.slice(0, 6);
  scanning = false;
  $('#rescanBtn').classList.remove('spin');
  renderFound();
}
$('#rescanBtn').onclick = () => discover();

function renderFound() {
  const box = $('#pcFound');
  box.innerHTML = '';
  const list = [];
  if (pairTarget) list.push({ ...pairTarget, sel: true });
  for (const f of found) list.push(f);
  // Recent PCs (Android app) that did not answer show as asleep.
  if (native) {
    try {
      for (const url of JSON.parse(native.recent())) {
        const ip = new URL(url).hostname;
        if (!list.some((x) => x.ip === ip)) list.push({ ip, host: ip, os: '', asleep: true, url });
      }
    } catch { /* ignore */ }
  }
  for (const pc of list) {
    const b = el('button', 'pc-btn' + (pc.sel ? ' sel' : ''));
    b.type = 'button';
    const main = span('main');
    main.append(el('b', '', pc.host.toUpperCase()), span('', pc.ip + (pc.os ? ' · ' + pc.os : '')));
    b.append(span('dot' + (pc.asleep ? ' off' : '')), main, span('go' + (pc.asleep ? ' off' : ''), pc.asleep ? (scanning ? 'looking…' : 'asleep') : 'pair →'));
    b.onclick = () => {
      if (pc.sel) return $('#pinInput').focus();
      const target = `${pc.ip}:${location.port || 8765}`;
      if (native) native.connect(target); else location.href = `http://${target}/`;
    };
    box.append(b);
  }
  const n = list.filter((x) => !x.asleep).length;
  $('#pcFoundLabel').textContent = `// wifi · ${scanning ? 'looking… ' : ''}${n} found`;
}

function setPin(v) {
  const d = String(v).replace(/\D/g, '').slice(0, 6);
  $('#pinInput').value = d;
  const boxes = $$('#pinBoxes > span');
  boxes.forEach((b, i) => { b.textContent = d[i] || ''; b.classList.toggle('cur', i === d.length); });
  $('#pinBoxes').classList.remove('bad');
  return d;
}
$('#pinInput').addEventListener('input', (e) => {
  const d = setPin(e.target.value);
  if (d.length === 6) $('#pairForm').requestSubmit();
});
$('#pinInput').addEventListener('blur', () => $$('#pinBoxes > span').forEach((b) => b.classList.remove('cur')));
$('#pinInput').addEventListener('focus', () => setPin($('#pinInput').value));

$('#pairForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pin = $('#pinInput').value.replace(/\D/g, '');
  if (!pin.length) return autoPair(); // no pin: ask the pc (you click Allow there)
  if (pin.length !== 6) { $('#pairError').textContent = '✗ enter the 6-digit pin shown on the pc'; $('#pinInput').focus(); return; }
  const name = LS.get('deviceName', guessDeviceName());
  $('#pairError').textContent = '';
  $('#pairSubmit').disabled = true;
  try {
    const res = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin, name }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Pairing failed');
    state.token = data.token;
    LS.set('token', data.token);
    LS.set('deviceName', name);
    setPin('');
    showApp();
  } catch (err) {
    const msg = err.message === 'Failed to fetch' ? 'cannot reach your pc. is phone deck running?' : err.message.toLowerCase();
    $('#pairError').textContent = '✗ ' + msg;
    $('#pinBoxes').classList.add('bad');
    vibrate([40, 60, 40]);
    setTimeout(() => setPin(''), 700);
  } finally { $('#pairSubmit').disabled = false; }
});
$('#scanBtn').onclick = () => native && native.scanQr();
$('#pinToggle').onclick = () => { $('#manualBox').hidden = !$('#manualBox').hidden; if (!$('#manualBox').hidden) $('#pinInput').focus(); };
window.onQr = (text) => {
  try {
    const u = new URL(text.includes('://') ? text : 'http://' + text);
    const pin = /pin=(\d{6})/.exec(u.hash)?.[1];
    if (u.host === location.host && pin) { setPin(pin); $('#pairForm').requestSubmit(); return; }
    if (u.host === location.host) return autoPair(); // this pc's code: ask it (Allow on the pc)
    native.connect(text);
  } catch { $('#pairError').textContent = '✗ that qr code is not a phone deck code'; }
};
window.onQrError = (m) => { if (m !== 'cancelled') $('#pairError').textContent = '✗ scan failed: ' + m; };

function unpair() {
  if (native?.saveToken && state.host) native.saveToken(state.host, '');
  state.token = null;
  LS.del('token');
  if (state.ws) { state.ws.onclose = null; state.ws.close(); }
  state.connected = false;
  showPair();
}

// ================================================================== connection
function showApp() {
  $('#pairScreen').hidden = true;
  $('#appScreen').hidden = false;
  showView(state.view);
  connect();
  if (state.prefs.wakeLock) requestWakeLock();
}

const hostName = () => (state.host || 'PC').toUpperCase();
function connText() {
  if (state.connected) return `● connected${state.latency != null ? ' ' + state.latency + 'ms' : ''}`;
  return state.retry > 1 ? '○ offline · reconnecting…' : '◐ connecting…';
}

function updateStatus() {
  const bar = $('#statusBar');
  bar.classList.toggle('off', !state.connected && state.retry > 1);
  bar.classList.toggle('wait', !state.connected && state.retry <= 1);
  let left = `[${hostName()}] ${connText()}`;
  let right = hhmm();
  if (state.view === 'tiles') right = `${liveButtons().length} live`;
  if (state.view === 'macros') { left = 'macros'; right = `${macroButtons().length} saved`; }
  if (state.view === 'profiles') { left = 'profiles'; right = `auto-switch ${state.prefs.autoSwitch ? 'on' : 'off'}`; }
  if (state.view === 'settings') { left = 'settings'; right = state.version ? 'v' + state.version : ''; }
  if (!state.connected && state.view !== 'deck' && state.view !== 'tiles') right = connText();
  $('#barLeft').textContent = left;
  $('#barRight').textContent = right;
  $('#grid').classList.toggle('offline', !state.connected);
  if (state.view === 'settings') renderPcs();
}

function connect() {
  if (state.ws && state.ws.readyState <= 1) return;
  updateStatus();
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  state.ws = ws;
  state.pingAt = 0;
  ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token: state.token }));
  ws.onmessage = (ev) => onMessage(JSON.parse(ev.data));
  ws.onclose = (ev) => {
    state.connected = false;
    state.latency = null;
    state.retry++;
    updateStatus();
    if (ev.code === 4001) {
      // this address may hold an old login (Wi-Fi vs Tailscale address): try the one the app keeps for this PC before giving up
      if (native?.sharedToken && !state.triedShared) {
        state.triedShared = true;
        return hello(location.host, 4000).then((j) => native.sharedToken(j.host)).catch(() => '').then((t) => {
          if (t && t !== state.token) { state.token = t; LS.set('token', t); return connect(); }
          toast('this phone is no longer paired', true); unpair();
        });
      }
      toast('this phone is no longer paired', true); return unpair();
    }
    const delay = Math.min(1000 * 2 ** Math.min(state.retry, 4), 10000);
    setTimeout(() => { if (state.token && document.visibilityState === 'visible') connect(); }, delay);
  };
  ws.onerror = () => {};
}

function ping() {
  if (!state.connected) return;
  if (state.pingAt && performance.now() - state.pingAt > 10000) {
    // No answer for 10s: the link died silently (e.g. Wi-Fi to mobile data), so reconnect now.
    const ws = state.ws, closed = ws.onclose;
    ws.onclose = ws.onmessage = null;
    ws.close();
    return closed({ code: 0 });
  }
  if (!state.pingAt) state.pingAt = performance.now();
  send({ t: 'ping' }, true);
}

function send(msg, quiet) {
  if (!state.ws || state.ws.readyState !== 1) { if (!quiet) toast('not connected to pc', true); return false; }
  state.ws.send(JSON.stringify(msg));
  return true;
}

function onMessage(m) {
  switch (m.t) {
    case 'init': state.triedShared = false;
      state.connected = true;
      state.retry = 0;
      setTimeout(() => window.phoneDeckShared?.(), 300);
      state.deck = m.deck;
      state.settings = m.settings;
      state.actions = m.actions;
      state.tileTypes = m.tileTypes || [];
      state.tiles = m.tiles || {};
      state.host = m.host;
      if (native?.saveToken) native.saveToken(m.host, state.token);
      if (native?.savePc && m.mac) native.savePc(m.host, m.mac); // to wake this PC later
      state.version = m.version;
      for (const e of $$('.host-name')) e.textContent = m.host.toUpperCase();
      $('#aboutText').textContent = `phone deck v${m.version} · ${m.host} · ${location.host}`;
      updateStatus();
      ping();
      if (m.focus) onFocus(m.focus);
      if (typeof pcSync === 'function') setTimeout(pcSync, 600); // what's already going on at the pc
      if (state.prefs.volume && m.platform === 'win32') send({ t: 'volume', op: 'get' }, true);
      renderAll();
      break;
    case 'deck': state.deck = m.deck; renderAll(); break;
    case 'settings': state.settings = m.settings; if (state.view === 'settings') renderSettings(); if (typeof renderRail === 'function' && typeof zonesActive === 'function' && zonesActive()) renderRail(); break;
    case 'result': onResult(m); break;
    case 'tile': onTile(m.key, m.value); break;
    case 'focus': onFocus(m); break;
    case 'pcev': if (typeof pcEvent === 'function') pcEvent(m); break; // zones.js: mic/camera, share, jobs, downloads
    case 'volume': state.volume = m; renderVolume(); break;
    case 'pong':
      if (state.pingAt) { state.latency = Math.round(performance.now() - state.pingAt); state.pingAt = 0; updateStatus(); }
      break;
    case 'saved': break;
    case 'error': toast(m.message, true); break;
  }
}

function onResult(m) {
  const p = state.pending.get(m.rid);
  state.pending.delete(m.rid);
  if (p?.onResult) return p.onResult(m);
  if (p?.button) recordStat(p.button.id, { last: { ok: m.ok, code: m.output?.code ?? (m.ok ? 0 : 1), ms: m.ms, at: Date.now() } });
  if (p?.el) showBadge(p.el, m.ok, badgeText(m));
  if (m.output) showOutput(m.output, m.ok, p?.button);
  else if (!m.ok) toast(m.message || 'failed', true);
  else if (m.message && m.message !== 'Done') toast(m.message);
  if (!m.ok) vibrate([40, 60, 40]);
  // A macro can end with "page <name>": switch the phone to that page.
  const steps = p?.button?.action?.type === 'macro' ? textToSteps(p.button.action.steps) : [];
  const pageStep = m.ok && [...steps].reverse().find((s) => s.verb === 'page');
  if (pageStep) goToPageByName(pageStep.arg);
}

function badgeText(m) {
  const code = m.output?.code;
  if (!m.ok) return code !== undefined && code !== 0 ? String(code).replace(/^step /, 's').slice(0, 6) : 'err';
  if (code === 0 || code === '0') return '0';
  return '';
}

function showBadge(k, ok, text) {
  k.classList.remove('busy', 'ok', 'fail');
  k.querySelector('.key-badge')?.remove();
  k.querySelector('.key-led')?.remove();
  const badge = span('key-badge');
  badge.append(iconSvg(ok ? 'check' : 'x', 12, 2.4), text || '');
  k.append(badge);
  k.classList.add(ok ? 'ok' : 'fail');
  clearTimeout(k._badgeTimer);
  k._badgeTimer = setTimeout(() => { k.classList.remove('ok', 'fail'); badge.remove(); }, ok ? 3000 : 8000);
}

// ================================================================== views
function showView(v) {
  state.view = v;
  for (const id of ['deck', 'tiles', 'macros', 'profiles', 'settings']) $('#view-' + id).hidden = id !== v;
  for (const b of $$('#bottomNav button[data-view]')) {
    b.classList.toggle('on', b.dataset.view === v);
    b.textContent = b.dataset.view === v ? `[${b.dataset.view}]` : b.dataset.view;
  }
  if (v !== 'deck') { state.editing = false; state.moveFrom = null; }
  updateStatus();
  renderAll();
}
for (const b of $$('#bottomNav button[data-view]')) b.onclick = () => showView(b.dataset.view);

function renderAll() {
  if (!state.deck) return;
  if (state.view === 'deck') render();
  if (state.view === 'tiles') renderTiles();
  if (state.view === 'macros') renderMacros();
  if (state.view === 'profiles') renderProfiles();
  if (state.view === 'settings') renderSettings();
  updateStatus();
}

// ================================================================== 02 deck
const deck = () => state.deck;
const slotCount = () => deck().grid.cols * deck().grid.rows;
function currentPage() {
  const pages = deck().pages;
  state.page = Math.min(Math.max(state.page, 0), pages.length - 1);
  return pages[state.page];
}
function padButtons(page) { while (page.buttons.length < slotCount()) page.buttons.push(null); }
function goToPageByName(name) {
  const n = String(name || '').trim().toLowerCase();
  const idx = deck().pages.findIndex((p) => p.name.toLowerCase() === n || p.id === n);
  if (idx >= 0) { state.page = idx; if (state.view !== 'deck') showView('deck'); else render(); }
}

function render() {
  if (!state.deck) return;
  const page = currentPage();
  padButtons(page);
  const { cols } = deck().grid;
  const grid = $('#grid');
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  grid.classList.toggle('editing', state.editing);
  grid.classList.toggle('hide-labels', !state.prefs.showLabels);
  grid.classList.toggle('offline', !state.connected);
  grid.innerHTML = '';

  const used = page.buttons.slice(0, slotCount()).some(Boolean);
  let lastFilled = -1;
  page.buttons.slice(0, slotCount()).forEach((b, i) => { if (b) lastFilled = i; });
  // Outside edit mode, trailing empty rows are not drawn.
  const shown = state.editing ? slotCount() : Math.ceil((lastFilled + 1 + (page.buttons[lastFilled]?.span === 2 ? 1 : 0)) / cols) * cols;
  for (let i = 0; i < Math.min(shown, slotCount()); i++) {
    const b = page.buttons[i];
    if (!b && i > 0 && page.buttons[i - 1]?.span === 2 && i % cols !== 0) continue; // covered by a 2-wide key
    const k = b ? keyEl(b, page.id) : el('button', 'key empty' + (state.editing ? '' : ' ghost'), state.editing ? '+' : '');
    k.dataset.slot = i;
    if (state.moveFrom === i) k.classList.add('move-src');
    grid.append(k);
  }
  if (!used && !state.editing) {
    const add = el('button', 'key empty', '+ add button');
    add.style.gridColumn = '1 / -1';
    add.style.fontSize = '12px';
    add.onclick = () => { state.editing = true; openEditor(0); };
    grid.append(add);
  }
  // A label that wraps to two lines hides its caption so it never touches the icon.
  requestAnimationFrame(() => {
    for (const lab of grid.querySelectorAll('.key-label')) {
      // Shrink a long single word until it fits the key instead of clipping it.
      for (let px = parseFloat(getComputedStyle(lab).fontSize); lab.scrollWidth > lab.clientWidth + 0.5 && px > 8.5; px -= 0.5) {
        lab.style.fontSize = px - 0.5 + 'px';
      }
      const lh = parseFloat(getComputedStyle(lab).lineHeight) || 14;
      lab.closest('.key').classList.toggle('two', lab.scrollHeight > lh * 1.5);
    }
  });
  renderTabs();
  $('#editBtn').textContent = state.editing ? 'done' : 'edit';
  $('#editBtn').classList.toggle('on', state.editing);
  const hint = $('#deckHint');
  hint.innerHTML = '';
  if (state.moveFrom !== null) hint.textContent = '// tap the slot to move it to';
  else if (state.editing) hint.textContent = '// editing · tap a key · tap the page tab to rename';
  else if (state.prefs.autoSwitch && state.focus.app) {
    const matched = pageAppsMatch(page, state.focus.app);
    hint.append('auto: ', el('b', '', state.focus.app), matched ? ` → ${page.name.toLowerCase()}` : ' · no page linked');
  } else hint.textContent = 'swipe for next page · hold a key to edit';
  LS.set('page', state.page);
  renderVolume();
}

/** Build a deck key element for a button. */
function keyEl(b, pageId) {
  const k = el('button', 'key' + (b.span === 2 ? ' span2' : ''));
  k.style.setProperty('--accent', accentOf(b.color));
  k.setAttribute('aria-label', b.label || 'button');
  if (b.live) {
    k.classList.add('live');
    k.dataset.tile = pageId + ':' + b.id;
    k.dataset.liveType = b.live.type;
    k._button = b;
    applyTile(k, state.tiles[k.dataset.tile]);
  } else {
    const text = span('key-text');
    const label = span('key-label', b.label || '');
    text.append(label, span('key-sub', subtitle(b)));
    k.append(makeIcon(b.icon, 20), text);
    if (b.led) k.append(span('key-led'));
  }
  return k;
}

function makeIcon(icon, size) {
  const wrap = span('key-icon');
  const svg = iconSvg(icon, size);
  if (svg) wrap.append(svg); else { wrap.textContent = icon || ''; wrap.style.fontSize = size + 'px'; }
  return wrap;
}

const prettyKeys = (k) => String(k || '').toLowerCase().replace(/shift/g, '⇧').replace(/\s+/g, '');
function subtitle(b) {
  const a = b.action || {};
  switch (a.type) {
    case 'hotkey': return prettyKeys(a.keys);
    case 'command': return (a.command || '').split('\n')[0];
    case 'text': return 'type ' + (a.text || '').replace(/\n/g, '⏎');
    case 'launch': return 'open ' + String(a.target || '').split(/[\\/]/).pop();
    case 'url': return String(a.url || '').replace(/^https?:\/\//, '');
    case 'media': return a.key === 'playpause' ? 'play/pause' : (a.key || 'media');
    case 'system': return a.op || '';
    case 'macro': { const n = textToSteps(a.steps).filter((s) => s.verb !== 'note').length; return `${n} step${n === 1 ? '' : 's'}`; }
    case 'page': return 'go to page';
    default: return '';
  }
}

function renderTabs() {
  const tabs = $('#tabs');
  tabs.innerHTML = '';
  deck().pages.forEach((p, i) => {
    const t = el('button', 'tab' + (i === state.page ? ' on' : ''));
    const nm = p.name.toLowerCase();
    t.textContent = `${i + 1}:${nm.length > 10 ? nm.split(/[\s&]+/)[0] : nm}`;
    t.title = p.name;
    t.onclick = () => {
      if (state.editing && i === state.page) return openPageEditor(i);
      state.page = i; render();
    };
    onLongPress(t, () => openPageEditor(i));
    tabs.append(t);
  });
  if (state.editing) {
    const add = el('button', 'tab add', '+ page');
    add.onclick = addPage;
    tabs.append(add);
  }
  tabs.querySelector('.on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

// ------------------------------------------------------------------ long press
function onLongPress(target, fn, ms = 480) {
  let timer = null; let start = null;
  const cancel = () => { clearTimeout(timer); timer = null; };
  target.addEventListener('pointerdown', (e) => {
    start = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => { timer = null; target._longPressed = true; vibrate(25); fn(e); }, ms);
  });
  target.addEventListener('pointermove', (e) => { if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel(); });
  target.addEventListener('pointerup', cancel);
  target.addEventListener('pointercancel', cancel);
  target.addEventListener('contextmenu', (e) => e.preventDefault());
  target.addEventListener('click', (e) => { if (target._longPressed) { target._longPressed = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
}

// Hold a key to edit it.
(() => {
  const grid = $('#grid');
  let timer = null; let start = null; let held = false;
  grid.addEventListener('pointerdown', (e) => {
    const k = e.target.closest('.key');
    if (!k || k.dataset.slot === undefined || state.editing) return;
    start = { x: e.clientX, y: e.clientY }; held = false;
    timer = setTimeout(() => {
      timer = null; held = true; vibrate(25);
      state.editing = true; render();
      openEditor(Number(k.dataset.slot));
    }, 520);
  });
  const cancel = () => { clearTimeout(timer); timer = null; };
  grid.addEventListener('pointermove', (e) => { if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel(); });
  grid.addEventListener('pointerup', cancel);
  grid.addEventListener('pointercancel', cancel);
  grid.addEventListener('contextmenu', (e) => e.preventDefault());
  grid.addEventListener('click', (e) => { if (held) { held = false; e.stopImmediatePropagation(); } }, true);
})();

// ------------------------------------------------------------------ pressing
$('#grid').addEventListener('click', (e) => {
  const k = e.target.closest('.key');
  if (!k || k.dataset.slot === undefined) return;
  const slot = Number(k.dataset.slot);
  const page = currentPage();
  const b = page.buttons[slot];

  if (state.editing) {
    if (state.moveFrom !== null) {
      const from = state.moveFrom;
      state.moveFrom = null;
      [page.buttons[from], page.buttons[slot]] = [page.buttons[slot], page.buttons[from]];
      saveDeck(); render();
      return;
    }
    return openEditor(slot);
  }
  if (b) pressButton(b, page, k);
});

function pressButton(b, page, k) {
  if (b.haptic !== false) vibrate(15);
  recordStat(b.id, { press: true });
  if (b.action?.type === 'page') {
    const idx = deck().pages.findIndex((p) => p.id === b.action.page);
    if (idx >= 0) { state.page = idx; showView('deck'); }
    return;
  }
  const rid = newRid();
  if (!send({ t: 'press', pageId: page.id, buttonId: b.id, rid })) return showBadge(k, false, 'off');
  k.classList.remove('ok', 'fail');
  k.classList.add('busy');
  k.querySelector('.key-badge')?.remove();
  const badge = span('key-badge', 'run…');
  k.append(badge);
  state.pending.set(rid, { el: k, button: b });
  setTimeout(() => {
    if (state.pending.get(rid)?.el === k) { state.pending.delete(rid); k.classList.remove('busy'); badge.remove(); }
  }, 65000);
}

// Swipe between pages
let touchStart = null;
$('#grid').addEventListener('touchstart', (e) => { touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }, { passive: true });
$('#grid').addEventListener('touchend', (e) => {
  if (!touchStart || state.editing) return;
  const dx = e.changedTouches[0].clientX - touchStart.x;
  const dy = e.changedTouches[0].clientY - touchStart.y;
  touchStart = null;
  if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5) {
    const n = deck().pages.length;
    state.page = (state.page + (dx < 0 ? 1 : -1) + n) % n;
    render();
  }
}, { passive: true });

function vibrate(p) {
  if (!state.prefs.haptics) return;
  if (native) { try { native.vibrate(Array.isArray(p) ? p.reduce((a, b) => a + b, 0) : p); } catch { /* ignore */ } }
  else if (navigator.vibrate) navigator.vibrate(p);
}

// ------------------------------------------------------------------ live tiles in the deck
function onTile(key, value) {
  if (value) state.tiles[key] = value; else delete state.tiles[key];
  for (const k of $$(`.key[data-tile="${CSS.escape(key)}"]`)) applyTile(k, value);
  if (state.view === 'tiles') renderTiles();
}

function tileAge() { return 'live'; }

function applyTile(k, v) {
  const b = k._button || {};
  const type = b.live?.type;
  const st = v?.state ? 'st-' + v.state : '';
  k.innerHTML = '';
  const head = el('span', 'tile-head');
  const left = span('');
  if (b.span === 2) left.append(iconSvg(type === 'git' ? 'git' : (ICONS[b.icon] ? b.icon : 'cpu'), 13) || '', `${b.label || type} · live`);
  else left.append(b.label || type || '');
  const right = span('', b.span === 2 ? (v ? 'now' : '…') : '');
  head.append(left, right);
  const val = span('tile-val ' + (type === 'git' ? 'st-ok' : st), v?.value ?? '…');
  if (type === 'git' && v?.state === 'warn') val.className = 'tile-val st-ok';
  if (b.span !== 2 && type !== 'git' && String(v?.value ?? '').length <= 6) val.classList.add('big');
  const sub = span('tile-sub');
  if (type === 'git' && v) {
    if (v.changed) sub.append(span('c-amber', `${v.changed} changed`), ' ', span('c-green', `+${v.add || 0}`), ' ', span('c-red', `−${v.del || 0}`));
    else sub.append(span('c-green', 'clean'));
    if (v.ahead) sub.append(` ↑${v.ahead}`);
    if (v.behind) sub.append(` ↓${v.behind}`);
  } else {
    sub.textContent = v?.sub ?? '';
    if (v?.state === 'bad' || v?.state === 'warn' || (type === 'http' && v?.state === 'ok')) sub.classList.add(st);
  }
  k.append(head, val, sub);
}

// ------------------------------------------------------------------ output panel
function showOutput(out, ok, button) {
  $('#outputTitle').textContent = `$ ${out.title}`;
  const cmdCwd = button?.action?.cwd || (button?.action?.type === 'command' || button?.action?.type === 'macro' ? state.settings.projectDir : '');
  $('#outputCwd').textContent = String(cmdCwd || '').replace('{projectDir}', state.settings.projectDir || '~');
  const body = $('#outputText');
  body.innerHTML = '';
  const lines = String(out.text).replace(/\s+$/, '').split('\n').slice(-200);
  for (const line of lines) body.append(outLine(line));
  const end = el('div', 'ln ' + (ok ? 'ln-ok' : 'ln-bad'), ok ? `✓ exit ${out.code ?? 0}` : `✗ ${out.code !== undefined ? 'exit ' + out.code : 'failed'}`);
  body.append(end);
  if (state.view !== 'deck') showView('deck');
  $('#output').hidden = false;
  $('#output').classList.remove('expanded');
  body.scrollTop = body.scrollHeight;
  $('#output').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function outLine(line) {
  const d = el('div', 'ln');
  const m = /^\s*(PASS|FAIL|ok|not ok)\b(.*)$/.exec(line);
  if (m) {
    const good = m[1] === 'PASS' || m[1] === 'ok';
    d.append(span(good ? 'tag-pass' : 'tag-fail', m[1]), m[2]);
    return d;
  }
  d.textContent = line;
  if (/\b(error|fail(ed|ure)?|rejected|fatal|denied)\b/i.test(line)) d.classList.add('ln-bad');
  else if (/\b(pass(ed)?|success|up to date|done|ok)\b/i.test(line)) d.classList.add('ln-ok');
  else if (/\b(warn(ing)?|modified|changed|behind|ahead)\b/i.test(line)) d.classList.add('ln-warn');
  return d;
}
$('#outputClose').onclick = () => { $('#output').hidden = true; };
$('#outputTitle').onclick = () => $('#output').classList.toggle('expanded');
onLongPress($('#outputText'), () => copyText($('#outputText').innerText));

async function copyText(text) {
  try {
    if (native?.copy) native.copy(text); else await navigator.clipboard.writeText(text);
    toast('copied');
  } catch { toast('copy needs https here', true); }
}

// ------------------------------------------------------------------ volume slider
function renderVolume() {
  const v = state.volume;
  const s = $('#volSlider');
  if (!v) { $('#volVal').textContent = '--'; return; }
  if (document.activeElement !== s && !s._dragging) s.value = v.level;
  $('#volVal').textContent = v.muted ? 'mute' : v.level + '%';
  $('#volVal').classList.toggle('c-amber', v.muted);
  for (const r of $$('.tile-vol')) { if (!r._dragging) r.value = v.level; }
  for (const t of $$('.tile-vol-v')) t.textContent = v.muted ? 'mute' : v.level;
}
function bindVolume(input, label) {
  let t = null;
  input.addEventListener('pointerdown', () => { input._dragging = true; });
  input.addEventListener('input', () => {
    label.textContent = input.value + (label.id === 'volVal' ? '%' : '');
    clearTimeout(t);
    t = setTimeout(() => send({ t: 'volume', op: 'set', level: Number(input.value) }), 120);
  });
  input.addEventListener('change', () => { input._dragging = false; });
}
bindVolume($('#volSlider'), $('#volVal'));

// ================================================================== 03 tiles view
function liveButtons() {
  const out = [];
  if (!state.deck) return out;
  const seen = new Set(); // the same tile on two pages is shown once
  deck().pages.forEach((p) => p.buttons.forEach((b) => {
    if (!b?.live) return;
    const k = JSON.stringify({ ...b.live, interval: undefined });
    if (seen.has(k)) return;
    seen.add(k); out.push({ b, p });
  }));
  return out;
}

function renderTiles() {
  const list = $('#tilesList');
  list.innerHTML = '';
  const items = liveButtons();
  // CPU + RAM share one wide card, like the design.
  const cpu = items.find((x) => x.b.live.type === 'cpu');
  const mem = items.find((x) => x.b.live.type === 'memory');
  for (const it of items) {
    if (it === mem && cpu) continue;
    if (it === cpu && mem) { list.append(sysCard(cpu, mem)); continue; }
    list.append(tileCard(it));
  }
  if (state.prefs.volume && state.volume) {
    const c = el('section', 'tcard w2');
    const lab = el('label');
    const r = el('input', 'tile-vol'); r.type = 'range'; r.min = 0; r.max = 100; r.value = state.volume.level; r.setAttribute('aria-label', 'PC volume');
    const v = span('v tile-vol-v', state.volume.muted ? 'mute' : String(state.volume.level));
    lab.append(iconSvg('volume', 14), 'vol', r, v);
    bindVolume(r, v);
    c.append(lab);
    list.append(c);
  }
  if (!items.length) {
    list.append(el('p', 'empty-note', 'No live tiles yet. On the deck, hold a key (or tap edit), then pick a live value: git, cpu, ram, clock, server up? or command output.'));
  }
}

function tileCard({ b, p }) {
  const key = p.id + ':' + b.id;
  const v = state.tiles[key];
  const type = b.live.type;
  const c = el('button', 'tcard');
  c.type = 'button';
  c.onclick = () => pressButton(b, p, c);
  const th = el('div', 'th');
  if (type === 'git') {
    c.classList.add('w2');
    const cwd = String(b.live.cwd || '{projectDir}').replace('{projectDir}', state.settings.projectDir || 'project');
    th.append(span('', `git · ${cwd}`), span('', v ? `↑${v.ahead || 0} ↓${v.behind || 0}` : ''));
    const tv = el('div', 'tv c-green');
    tv.append(iconSvg('git', 14), v?.value ?? '…');
    const files = el('div', 'files');
    for (const f of v?.files || []) {
      files.append(span(f.s === 'A' ? 'c-green' : f.s === 'D' ? 'c-red' : 'c-amber', f.s), ' ' + f.f, el('br'));
    }
    if (v?.more) files.append(span('dim', `+${v.more} more`), el('br'));
    if (v && !v.changed) files.append(span('dim', 'working tree clean'));
    if (v?.changed) { const r = span('r'); r.append(span('c-green', `+${v.add || 0}`), ' ', span('c-red', `−${v.del || 0}`)); files.prepend(r); }
    c.append(th, tv, files);
    return c;
  }
  if (type === 'http') {
    th.append(span('', b.label || 'server'));
    const up = v?.state !== 'bad';
    if (v && !up) c.classList.add('bad');
    const tv = el('div', 'tv', v?.port || (b.live.url || '').replace(/^https?:\/\//, ''));
    const ts = el('div', 'ts ' + (v ? (up ? 'c-green' : 'c-red') : 'dim'), v ? (up ? `● up · ${v.sub || ''}` : '● down') : '…');
    c.append(th, tv, ts);
    return c;
  }
  if (type === 'clock') {
    th.append(span('', 'clock · ' + (Intl.DateTimeFormat().resolvedOptions().timeZone || '').split('/').pop().toLowerCase()));
    const tv = el('div', 'tv huge');
    const val = String(v?.value ?? hhmm());
    const m = /^(\d+:\d+)(:\d+)?$/.exec(val);
    if (m) { tv.append(m[1]); if (m[2]) tv.append(el('small', '', m[2])); } else tv.append(val);
    c.append(th, tv);
    if (v?.sub) c.append(el('div', 'ts dim', v.sub));
    return c;
  }
  if (type === 'command') {
    c.classList.add('w2');
    th.append(span('', `$ ${b.live.command || b.label}${b.live.interval ? ' · every ' + b.live.interval + 's' : ''}`), span('', b.label || ''));
    c.append(th, el('div', 'pre', v?.sub ? `${v.value}\n${v.sub}` : (v?.value ?? '…')));
    return c;
  }
  th.append(span('', b.label || type));
  c.append(th, el('div', 'tv ' + (v?.state ? 'st-' + v.state : ''), v?.value ?? '…'));
  if (v?.sub) c.append(el('div', 'ts dim', v.sub));
  return c;
}

function sysCard(cpu, mem) {
  const vc = state.tiles[cpu.p.id + ':' + cpu.b.id];
  const vm = state.tiles[mem.p.id + ':' + mem.b.id];
  const c = el('section', 'tcard w2');
  const th = el('div', 'th');
  th.append(span('', `cpu ${vc?.value ?? '…'}`), span('', `ram ${vm?.value ?? '…'}${vm?.sub ? ' · ' + vm.sub : ''}`));
  const bars = el('div'); bars.style.cssText = 'display:flex;gap:8px';
  const mk = (lvl, color) => { const o = el('div', 'bar2'); const i = el('div'); i.style.width = Math.round((lvl || 0) * 100) + '%'; i.style.background = color; o.append(i); return o; };
  bars.append(mk(vc?.level, 'var(--cyan)'), mk(vm?.level, 'var(--magenta)'));
  c.append(th, bars);
  return c;
}

// ================================================================== macros list
function macroButtons() {
  const out = [];
  if (!state.deck) return out;
  deck().pages.forEach((p, pi) => p.buttons.forEach((b, slot) => { if (b?.action?.type === 'macro') out.push({ b, p, pi, slot }); }));
  return out;
}

function renderMacros() {
  const list = $('#macroList');
  list.innerHTML = '';
  for (const { b, p, pi, slot } of macroButtons()) {
    const row = el('button', 'box-row');
    row.type = 'button';
    row.style.setProperty('--accent', accentOf(b.color));
    const main = span('main');
    main.append(span('t', b.label || 'macro'), span('s', `${p.name.toLowerCase()}/${slot + 1} · ${subtitle(b)}`));
    row.append(makeIcon(b.icon, 18), main, span('arrow', '→'));
    row.onclick = () => openMacro({ button: JSON.parse(JSON.stringify(b)), pageIdx: pi, slot, from: 'list' });
    list.append(row);
  }
  if (!list.children.length) list.append(el('div', 'box-foot', 'no macros yet'));
  else list.lastChild.style.borderBottom = '0';
}

$('#newMacro').onclick = () => {
  const page = currentPage();
  padButtons(page);
  const slot = page.buttons.findIndex((b, i) => !b && i < slotCount());
  if (slot < 0) return toast('this page is full · pick another page on the deck', true);
  openMacro({ button: { id: uid(), label: 'macro', icon: 'layers', color: '#C084FC', action: { type: 'macro', steps: '' } }, pageIdx: state.page, slot, from: 'list', isNew: true });
};

// ================================================================== 05 macro builder
const VERBS = {
  key: { label: 'key', cls: 'v-key', hint: 'ctrl+s' },
  text: { label: 'type', cls: 'v-type', hint: 'hello\\n' },
  enter: { label: 'key', cls: 'v-key', hint: '' },
  wait: { label: 'wait', cls: 'v-wait', hint: '300' },
  run: { label: 'cmd', cls: 'v-cmd', hint: 'git add -A' },
  terminal: { label: 'term', cls: 'v-term', hint: 'npm test' },
  open: { label: 'open', cls: 'v-open', hint: 'https://…' },
  launch: { label: 'app', cls: 'v-app', hint: 'code' },
  media: { label: 'media', cls: 'v-media', hint: 'playpause' },
  page: { label: 'page', cls: 'v-page', hint: 'git' },
};
const ADD_VERBS = [['key', 'key'], ['text', 'type'], ['wait', 'wait'], ['run', 'cmd'], ['open', 'open'], ['media', 'media'], ['page', 'page'], ['terminal', 'term'], ['launch', 'app']];
const VERB_ALIAS = { keys: 'key', hotkey: 'key', press: 'key', type: 'text', sleep: 'wait', delay: 'wait', cmd: 'run', url: 'open', app: 'launch' };

/** Macro text -> steps. A "# note" line right before a step becomes that step's note. */
function textToSteps(src) {
  const steps = [];
  let note = '';
  for (const raw of String(src || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#') || line.startsWith('//')) { note = line.replace(/^(#|\/\/)\s?/, ''); continue; }
    const m = /^(\S+)\s*(.*)$/.exec(line);
    const verb = VERB_ALIAS[m[1].toLowerCase()] || m[1].toLowerCase();
    steps.push({ verb, arg: m[2], note });
    note = '';
  }
  return steps;
}
function stepsToText(steps) {
  return steps.map((s) => (s.note ? `# ${s.note}\n` : '') + (s.verb + ' ' + s.arg).trim()).join('\n');
}
function stepMain(s) {
  if (s.verb === 'key') return prettyKeys(s.arg);
  if (s.verb === 'enter') return 'enter';
  if (s.verb === 'wait') return `${parseInt(s.arg, 10) || 0} ms`;
  if (s.verb === 'page') return '→ ' + s.arg;
  if (s.verb === 'text') return s.arg.replace(/\\n/g, '⏎');
  return s.arg;
}

let mb = null; // { button, pageIdx, slot, from, isNew, steps, editing, onSave }

function openMacro(opts) {
  mb = { ...opts, steps: textToSteps(opts.button.action.steps), editing: null };
  mb.stop = opts.button.action.stopOnError !== false;
  $('#mbLog').hidden = true;
  $('#macroPanel').hidden = false;
  renderMacro();
  if (!mb.steps.length) { mb.steps.push({ verb: 'key', arg: '', note: '' }); mb.editing = 0; renderMacro(); }
}
function closeMacro() { $('#macroPanel').hidden = true; mb = null; renderAll(); }
$('#mbBack').onclick = () => {
  if (!mb) return;
  if (mb.from === 'editor') { $('#macroPanel').hidden = true; mb = null; return; }
  closeMacro();
};

function renderMacro() {
  const page = deck().pages[mb.pageIdx];
  $('#mbName').textContent = (mb.button.label || 'macro').toLowerCase().replace(/\s+/g, '-');
  $('#mbCount').textContent = `${mb.steps.length} step${mb.steps.length === 1 ? '' : 's'}`;
  const info = $('#mbInfo');
  info.innerHTML = '';
  info.append('bound to ', span('nm', mb.button.label || 'macro'), ` on ${page.name.toLowerCase()}/${mb.slot + 1} · drag to reorder`);
  $('#mbStop').classList.toggle('on', mb.stop);
  const box = $('#mbSteps');
  box.innerHTML = '';
  mb.steps.forEach((s, i) => box.append(mb.editing === i ? stepEditor(s, i) : stepCard(s, i)));
  const add = $('#mbAdd');
  if (!add.children.length) {
    for (const [verb, label] of ADD_VERBS) {
      const b = el('button', '', '+ ' + label);
      b.type = 'button';
      b.onclick = () => {
        mb.steps.push({ verb, arg: verb === 'wait' ? '300' : '', note: '' });
        mb.editing = verb === 'wait' ? null : mb.steps.length - 1;
        renderMacro();
        box.lastChild?.scrollIntoView({ block: 'nearest' });
        box.lastChild?.querySelector('input')?.focus();
      };
      add.append(b);
    }
  }
}

function stepCard(s, i) {
  const v = VERBS[s.verb] || { label: s.verb, cls: 'v-wait' };
  const row = el('div', 'step');
  const grip = span('grip'); grip.append(iconSvg('drag', 16));
  const main = span('main');
  const a = span('a' + (s.arg || s.verb === 'enter' ? '' : ' empty'), stepMain(s) || 'tap ✎ to set');
  main.append(a);
  if (s.note) main.append(span('d', s.note));
  const pen = el('button', 'pen'); pen.type = 'button'; pen.setAttribute('aria-label', `Edit step ${i + 1}`);
  pen.append(iconSvg('edit', 16));
  pen.onclick = () => { mb.editing = i; renderMacro(); };
  row.append(grip, span('n', String(i + 1).padStart(2, '0')), span('verb ' + v.cls, v.label), main, pen);
  dragSort(grip, row, i);
  return row;
}

function stepEditor(s, i) {
  const v = VERBS[s.verb] || { label: s.verb, cls: '', hint: '' };
  const box = el('div', 'step-edit');
  const head = el('div', 'f-row');
  head.append(span('f-label ' + v.cls, `${String(i + 1).padStart(2, '0')} ${v.label}`));
  const arg = el('input', 'f-input'); arg.value = s.arg; arg.placeholder = v.hint; arg.autocapitalize = 'off'; arg.spellcheck = false;
  if (s.verb === 'wait') arg.inputMode = 'numeric';
  if (s.verb === 'page') { arg.setAttribute('list', 'pageNames'); }
  head.append(arg);
  const noteRow = el('div', 'f-row');
  const note = el('input', 'f-input'); note.value = s.note || ''; note.placeholder = 'note (optional), e.g. save all';
  noteRow.append(span('f-label', 'note'), note);
  const acts = el('div', 'acts');
  const rm = el('button', 'rm', 'delete'); rm.type = 'button';
  rm.onclick = () => { mb.steps.splice(i, 1); mb.editing = null; renderMacro(); };
  const ok = el('button', 'ok', 'done'); ok.type = 'button';
  const commit = () => { s.arg = arg.value.trim(); s.note = note.value.trim(); mb.editing = null; renderMacro(); };
  ok.onclick = commit;
  arg.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
  acts.append(rm, ok);
  box.append(head, noteRow, acts);
  if (s.verb === 'page') {
    const dl = el('datalist'); dl.id = 'pageNames';
    for (const p of deck().pages) dl.append(Object.assign(el('option'), { value: p.name.toLowerCase() }));
    box.append(dl);
  }
  return box;
}

/** Drag a step card by its grip to reorder. */
function dragSort(grip, row, index) {
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const h = row.getBoundingClientRect().height + 8;
    row.classList.add('drag');
    const move = (ev) => { row.style.transform = `translate(10px, ${ev.clientY - startY}px) rotate(-1deg)`; };
    const up = (ev) => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
      const to = Math.max(0, Math.min(mb.steps.length - 1, index + Math.round((ev.clientY - startY) / h)));
      if (to !== index) { const [s] = mb.steps.splice(index, 1); mb.steps.splice(to, 0, s); vibrate(10); }
      renderMacro();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  });
}

$('#mbStop').onclick = () => { mb.stop = !mb.stop; renderMacro(); };
function macroAction() {
  const steps = mb.steps.filter((s) => s.arg || s.verb === 'enter');
  return { type: 'macro', steps: stepsToText(steps), stopOnError: mb.stop };
}
$('#mbRun').onclick = () => {
  const action = macroAction();
  if (!action.steps.trim()) return toast('add at least one step', true);
  const log = $('#mbLog');
  log.hidden = false;
  log.innerHTML = '';
  log.append(el('div', 'head', `▶ test run ${hhmm()}`), el('div', 'ln dim', 'running…'));
  log.scrollIntoView({ block: 'nearest' });
  const rid = newRid();
  if (!send({ t: 'test', action, rid })) { log.lastChild.textContent = '✗ not connected'; return; }
  state.pending.set(rid, {
    onResult: (m) => {
      log.innerHTML = '';
      log.append(el('div', 'head', `▶ test run ${hhmm()}`));
      const lines = String(m.output?.text || '').split('\n').filter(Boolean);
      const last = lines.pop();
      for (const l of lines) {
        const d = el('div', 'ln');
        const okm = /^(\d+ .*?)\s+(ok)( \d+ms)?$/.exec(l);
        if (okm) d.append(okm[1] + ' ', span('c-green', 'ok'), okm[3] || '');
        else { d.textContent = l; if (/failed|stopped/.test(l)) d.classList.add('ln-bad'); }
        log.append(d);
      }
      log.append(el('div', 'ln ' + (m.ok ? 'ln-ok' : 'ln-bad'), last || m.message || (m.ok ? 'ok' : 'failed')));
      vibrate(m.ok ? 15 : [40, 60, 40]);
      log.scrollIntoView({ block: 'nearest' });
    },
  });
};
$('#mbSave').onclick = () => {
  const action = macroAction();
  if (!action.steps.trim()) return toast('add at least one step', true);
  if (mb.from === 'editor') {
    mb.onSave(action);
    $('#macroPanel').hidden = true; mb = null;
    return;
  }
  const page = deck().pages[mb.pageIdx];
  padButtons(page);
  const existing = page.buttons[mb.slot];
  if (mb.isNew && existing) return toast('that slot is taken now · try again', true);
  page.buttons[mb.slot] = { ...mb.button, action };
  saveDeck();
  toast('macro saved');
  closeMacro();
};
$('#mbName').parentElement.addEventListener('contextmenu', (e) => e.preventDefault());

// ================================================================== 06 profiles
function pageAppsMatch(page, app) {
  return (page.apps || '').split(',').map((a) => a.trim().toLowerCase().replace(/\.exe$/, ''))
    .filter(Boolean).includes(String(app).toLowerCase());
}
const FRIENDLY = { code: 'VS Code', chrome: 'Chrome', msedge: 'Edge', firefox: 'Firefox', windowsterminal: 'terminal', cmd: 'command prompt',
  powershell: 'PowerShell', pwsh: 'PowerShell', obs64: 'OBS Studio', spotify: 'Spotify', discord: 'Discord', explorer: 'File Explorer',
  devenv: 'Visual Studio', idea64: 'IntelliJ', slack: 'Slack', zoom: 'Zoom', teams: 'Teams', 'ms-teams': 'Teams', figma: 'Figma' };
const friendly = (apps) => apps.split(',').map((a) => FRIENDLY[a.trim().toLowerCase().replace(/\.exe$/, '')]).filter(Boolean).join(', ');
const exe = (a) => (/\.exe$/i.test(a) ? a : a + '.exe');

let switchTimer = null;
function onFocus(f) {
  state.focus = { app: f.app || '', title: f.title || '', path: f.path || '', game: !!f.game };
  if (typeof zAutoZone === 'function') zAutoZone(state.focus); // zones.js: open the page for this app
  if (!state.deck) return;
  if (state.view === 'profiles') renderProfiles();
  if (!state.focus.app) return;
  const blocked = state.editing || !$('#editor').hidden || !$('#macroPanel').hidden || document.querySelector('dialog[open]');
  if (state.prefs.autoSwitch && !blocked) {
    const idx = deck().pages.findIndex((p) => pageAppsMatch(p, state.focus.app));
    clearTimeout(switchTimer);
    if (idx >= 0 && idx !== state.page) {
      switchTimer = setTimeout(() => {
        if (state.pageBeforeAuto === null) state.pageBeforeAuto = state.page;
        state.page = idx; state.switchedAt = Date.now();
        if (state.view === 'deck') render();
      }, state.prefs.switchDelay);
    } else if (idx < 0 && state.prefs.goBack && state.pageBeforeAuto !== null && !/^(explorer|searchhost|shellexperiencehost)$/i.test(state.focus.app)) {
      switchTimer = setTimeout(() => {
        state.page = state.pageBeforeAuto; state.pageBeforeAuto = null; state.switchedAt = Date.now();
        if (state.view === 'deck') render();
      }, state.prefs.switchDelay);
    }
  }
  if (state.view === 'deck') render();
}

function ago(t) {
  if (!t) return '';
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? 'switched just now' : `switched ${Math.round(s / 60)} min ago`;
}

function renderProfiles() {
  syncToggles();
  const match = state.focus.app ? deck().pages.find((p) => pageAppsMatch(p, state.focus.app)) : null;
  $('#focusCard').classList.toggle('match', !!match);
  const now = $('#focusNow');
  now.innerHTML = '';
  if (state.focus.app) now.append(exe(state.focus.app), ' ', span('dim', '→'), ' ', span(match ? 'c-green' : 'dim', match ? match.name.toLowerCase() : 'stay'));
  else now.textContent = '—';
  $('#focusSub').textContent = [state.focus.title, ago(state.switchedAt)].filter(Boolean).join(' · ');
  const list = $('#profileList');
  list.innerHTML = '';
  deck().pages.forEach((p, i) => {
    if (!p.apps) return;
    const row = el('button', 'box-row' + (match === p ? ' sel' : ''));
    row.type = 'button';
    const main = span('main');
    main.append(span('t', p.apps.split(',').map((a) => exe(a.trim())).join(', ')), span('s', friendly(p.apps) || `${p.buttons.filter(Boolean).length} buttons`));
    row.append(span('dot' + (match === p ? ' on' : '')), main, span('arrow', '→'), span('to' + (match === p ? ' c-green' : ''), p.name.toLowerCase()));
    row.onclick = () => openPageEditor(i);
    list.append(row);
  });
  const other = el('div', 'box-foot');
  other.append(span('', ''), span('', 'anything else'), '→', span('', 'stay'));
  other.children[0].style.width = '8px';
  other.children[1].style.flex = '1';
  other.children[2].style.width = '56px';
  list.append(other);
  $('#delayVal').textContent = state.prefs.switchDelay + ' ms';
  $('#linkAppBtn').lastChild.textContent = state.focus.app ? `link ${exe(state.focus.app)} to page` : 'link running app to page';
}

$('#delayRow').onclick = () => {
  const opts = [0, 400, 1000, 2000];
  const i = (opts.indexOf(state.prefs.switchDelay) + 1) % opts.length;
  setPref('switchDelay', opts[i]);
  renderProfiles();
};

$('#linkAppBtn').onclick = () => {
  const app = state.focus.app;
  if (!app) return toast('focus an app on your pc first', true);
  $('#linkTitle').textContent = `link ${exe(app)} to page`;
  const box = $('#linkPages');
  box.innerHTML = '';
  deck().pages.forEach((p) => {
    const c = el('button', 'page-chip' + (pageAppsMatch(p, app) ? ' add' : ''), p.name.toLowerCase());
    c.type = 'button';
    c.onclick = () => {
      for (const q of deck().pages) { // one page per app
        if (q === p || !q.apps) continue;
        const rest = q.apps.split(',').map((a) => a.trim()).filter((a) => a && a.toLowerCase().replace(/\.exe$/, '') !== app.toLowerCase());
        if (rest.length) q.apps = rest.join(', '); else delete q.apps;
      }
      const list = (p.apps || '').split(',').map((a) => a.trim()).filter(Boolean);
      if (!pageAppsMatch(p, app)) list.push(app);
      p.apps = list.join(', ');
      saveDeck(); $('#linkSheet').close(); renderProfiles();
      toast(`${app} → ${p.name.toLowerCase()}`);
    };
    box.append(c);
  });
  $('#linkSheet').showModal();
};
$('#linkCancel').onclick = () => $('#linkSheet').close();

// ================================================================== 08 settings
function syncToggles() {
  for (const t of $$('.toggle[data-pref]')) {
    t.classList.toggle('on', !!state.prefs[t.dataset.pref]);
    t.setAttribute('aria-pressed', String(!!state.prefs[t.dataset.pref]));
  }
}
function setPref(k, v) { state.prefs[k] = v; LS.set(k, v); }

async function renderPcs() {
  const box = $('#pcList');
  const rows = [{ host: hostName(), url: location.origin + '/', current: true }];
  if (native) {
    try { for (const u of JSON.parse(native.recent())) if (new URL(u).host !== location.host) rows.push({ host: new URL(u).hostname, url: u }); } catch { /* ignore */ }
  }
  box.innerHTML = '';
  for (const r of rows) {
    const row = el('div', 'pc-row' + (r.current ? ' sel' : ''));
    const st = span('st');
    if (r.current) { st.className = 'st ' + (state.connected ? 'c-green' : 'c-amber'); st.textContent = state.connected ? `● connected${state.latency != null ? ' · ' + state.latency + 'ms' : ''}` : '◐ reconnecting…'; }
    else { st.className = 'st dim'; st.textContent = '○ checking…'; }
    const b = el('button', 'mini-btn', r.current ? 'active' : 'use');
    b.type = 'button';
    if (!r.current) b.onclick = () => native.connect(r.url);
    else b.disabled = true;
    const nm = span('nm', r.host);
    row.append(nm, st, b);
    box.append(row);
    if (!r.current) {
      hello(new URL(r.url).host, 1500).then((j) => { nm.textContent = j.host.toUpperCase(); st.className = 'st c-green'; st.textContent = '● online'; })
        .catch(() => { st.textContent = '○ offline'; });
    }
  }
  const add = el('button', 'add-pc', native ? '+ pair another pc' : `phone address: ${location.host}`);
  add.type = 'button';
  if (native) add.onclick = () => native.changePc(); else add.style.color = 'var(--dim)';
  box.append(add);
}

function renderSettings() {
  syncToggles();
  renderPcs();
  if (document.activeElement !== $('#projectDir')) $('#projectDir').value = state.settings.projectDir || '';
  $('#terminalSel').value = state.settings.terminal || 'auto';
  if (!state.deck) return;
  $('#colsVal').textContent = deck().grid.cols;
  $('#rowsVal').textContent = deck().grid.rows;
  const chips = $('#pageChips');
  chips.innerHTML = '';
  deck().pages.forEach((p, i) => {
    const c = el('button', 'page-chip');
    c.type = 'button';
    c.append(iconSvg('drag', 12), p.name.toLowerCase());
    c.onclick = () => openPageEditor(i);
    chips.append(c);
  });
  const add = el('button', 'page-chip add', '+ page');
  add.type = 'button';
  add.onclick = addPage;
  chips.append(add);
}

for (const t of $$('.toggle[data-pref]')) {
  t.onclick = () => {
    const k = t.dataset.pref;
    setPref(k, !state.prefs[k]);
    syncToggles();
    if (k === 'wakeLock') state.prefs.wakeLock ? requestWakeLock() : releaseWakeLock();
    if (k === 'showLabels') render();
    if (k === 'volume' && state.prefs.volume) send({ t: 'volume', op: 'get' }, true);
    if (k === 'autoSwitch') updateStatus();
    applyPrefs();
  };
}

function saveServerSettings() {
  const s = { projectDir: $('#projectDir').value.trim(), terminal: $('#terminalSel').value };
  state.settings = { ...state.settings, ...s };
  if (send({ t: 'saveSettings', settings: s })) toast('saved');
}
$('#projectDir').addEventListener('change', saveServerSettings);
$('#terminalSel').addEventListener('change', saveServerSettings);

for (const b of $$('[data-step]')) {
  b.onclick = () => {
    const [k, d] = b.dataset.step.split(':');
    const g = deck().grid;
    const max = k === 'cols' ? 8 : 10;
    g[k] = Math.min(max, Math.max(1, g[k] + Number(d)));
    saveDeck(); renderSettings();
  };
}

$('#fullscreenBtn').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => toast('full screen not allowed here', true));
};
$('#integrationsRow').onclick = () => { if (typeof openObsTab === 'function') openObsTab(); };
$('#unpairBtn').onclick = () => { if (confirm('Unpair this phone? You will need a new PIN to reconnect.')) unpair(); };
$('#resetBtn').onclick = () => {
  if (!confirm('Replace all your buttons with the default coding deck? Export first if you want a backup.')) return;
  send({ t: 'resetDeck' });
  state.page = 0;
  toast('deck reset');
};
$('#exportBtn').onclick = () => {
  $('#transferTitle').textContent = 'export deck · long-press to copy';
  $('#transferText').value = JSON.stringify(state.deck, null, 2);
  $('#transferApply').hidden = true;
  $('#transfer').showModal();
};
$('#importBtn').onclick = () => {
  $('#transferTitle').textContent = 'import deck · paste json';
  $('#transferText').value = '';
  $('#transferApply').hidden = false;
  $('#transfer').showModal();
};
$('#transferCancel').onclick = () => $('#transfer').close();
$('#transferForm').addEventListener('submit', (e) => {
  e.preventDefault();
  try {
    const d = JSON.parse($('#transferText').value);
    if (!Array.isArray(d.pages) || !d.grid) throw new Error('not a deck');
    state.deck = d; state.page = 0;
    saveDeck(); renderAll();
    $('#transfer').close();
    toast('deck imported');
  } catch (err) { toast('invalid deck json: ' + err.message, true); }
});

// ================================================================== edit mode
$('#editBtn').onclick = () => {
  state.editing = !state.editing;
  state.moveFrom = null;
  render();
};

function saveDeck() { send({ t: 'saveDeck', deck: state.deck, rid: newRid() }); }

// ================================================================== 04 button editor
let editSlot = null;
let draft = null;
let showAllIcons = false;

const FIELD_LABEL = { command: 'run', cwd: 'cwd', mode: 'output', keys: 'keys', target: 'target', args: 'args', key: 'control', repeat: 'repeat',
  page: 'page', op: 'action', text: 'text', enter: 'enter', url: 'url', seconds: 'seconds', interval: 'every', stopOnError: 'on error' };
const OPTION_LABEL = { output: 'show on phone', terminal: 'new window', silent: 'hidden', playpause: 'play/pause', taskmgr: 'task mgr' };
const ACTION_SHORT = { hotkey: 'keys', text: 'text', launch: 'app', url: 'open', command: 'cmd', media: 'media', system: 'windows', macro: 'macro', page: 'page' };

function openEditor(slot, preset) {
  editSlot = slot;
  const page = currentPage();
  padButtons(page);
  const existing = page.buttons[slot];
  draft = preset || (existing ? JSON.parse(JSON.stringify(existing))
    : { id: uid(), label: '', icon: 'star', color: COLORS[0], action: { type: 'hotkey', keys: '' } });
  draft.span = draft.span || 1;
  showAllIcons = false;
  const f = $('#editorForm');
  $('#editorTitle').textContent = `${existing ? 'edit' : 'new'} button · ${page.name.toLowerCase()}/${slot + 1}`;
  f.label.value = draft.label || '';
  $('#deleteBtn').hidden = !existing;
  $('#moveBtn').hidden = !existing;
  $('.panel-foot').style.gridTemplateColumns = existing ? '' : 'repeat(2, minmax(0, 1fr))';
  $('#editorLog').hidden = true;
  renderMeta();
  renderIconGrid();
  renderColors();
  renderSpan();
  renderActionChips();
  renderLiveChips();
  $('#hapticToggle').classList.toggle('on', draft.haptic !== false);
  updatePreview();
  $('#editor').hidden = false;
  $('#editorForm').scrollTop = 0;
}

function renderMeta() {
  const page = currentPage();
  const m = $('#editorMeta');
  m.innerHTML = '';
  m.append(`slot ${editSlot + 1} of ${slotCount()} · page ${page.name.toLowerCase()}`, el('br'));
  const s = stats[draft.id];
  if (s?.last) {
    const ok = s.last.ok;
    m.append('last run ', span(ok ? 'c-green' : 'c-red', `${ok ? 'exit ' + (s.last.code ?? 0) : '✗ ' + (s.last.code ?? 'failed')}${s.last.ms != null ? ' · ' + (s.last.ms / 1000).toFixed(1) + 's' : ''}`), el('br'));
  } else m.append('not run yet', el('br'));
  const n = s && s.w === weekNo() ? s.n : 0;
  m.append(`pressed ${n}× this week`);
}

function closeEditor() { $('#editor').hidden = true; render(); }
$('#editorEsc').onclick = closeEditor;

function renderIconGrid() {
  const g = $('#iconGrid');
  g.innerHTML = '';
  let list = showAllIcons ? ICON_CHOICES : QUICK_ICONS.slice();
  if (!showAllIcons && ICONS[draft.icon] && !list.includes(draft.icon)) list = [draft.icon, ...list.slice(0, 5)];
  for (const name of list) {
    const b = el('button', draft.icon === name ? 'on' : '');
    b.type = 'button';
    b.setAttribute('aria-label', name);
    b.append(iconSvg(name, 16));
    b.onclick = () => { draft.icon = name; renderIconGrid(); updatePreview(); };
    g.append(b);
  }
  if (!ICONS[draft.icon] && draft.icon) {
    const b = el('button', 'on', draft.icon); b.type = 'button'; b.setAttribute('aria-label', 'emoji ' + draft.icon);
    g.prepend(b);
  }
  const more = el('button', 'more', showAllIcons ? '−' : '…');
  more.type = 'button';
  more.setAttribute('aria-label', showAllIcons ? 'Fewer icons' : 'More icons');
  more.onclick = () => { showAllIcons = !showAllIcons; renderIconGrid(); };
  g.append(more);
  if (showAllIcons) {
    const emo = el('button', 'more', 'abc');
    emo.type = 'button';
    emo.setAttribute('aria-label', 'Use emoji or text');
    emo.onclick = () => { const t = prompt('Emoji or short text for the icon', ICONS[draft.icon] ? '' : draft.icon); if (t) { draft.icon = t.slice(0, 4); renderIconGrid(); updatePreview(); } };
    g.append(emo);
  }
}

function renderColors() {
  const row = $('#colorRow');
  row.innerHTML = '';
  const cur = accentOf(draft.color).toLowerCase();
  const list = COLORS.map((c) => c.toLowerCase()).includes(cur) || cur === '#d7e5db' ? [...COLORS, '#D7E5DB'] : [...COLORS, accentOf(draft.color)];
  for (const c of list) {
    const b = el('button', cur === c.toLowerCase() ? 'on' : '');
    b.type = 'button';
    b.style.background = c;
    b.setAttribute('aria-label', 'color ' + c);
    b.onclick = () => { draft.color = c; renderColors(); updatePreview(); };
    row.append(b);
  }
}

function renderSpan() {
  for (const c of $$('#spanChips .chip')) {
    c.classList.toggle('on', Number(c.dataset.span) === draft.span);
    c.onclick = () => { draft.span = Number(c.dataset.span); renderSpan(); };
  }
}

function updatePreview() {
  const b = collectDraft();
  const p = $('#edPreview');
  p.style.setProperty('--accent', accentOf(b.color));
  p.innerHTML = '';
  const t = el('span');
  t.append(span('nm', b.label || '—'), el('br'), span('sb', b.live ? 'live · ' + b.live.type : subtitle(b)));
  p.append(makeIcon(b.icon, 20), t);
}
$('#editorForm').label.addEventListener('input', updatePreview);
$('#hapticToggle').onclick = () => { draft.haptic = draft.haptic === false; $('#hapticToggle').classList.toggle('on', draft.haptic !== false); };

function renderActionChips() {
  const box = $('#actionChips');
  box.innerHTML = '';
  for (const a of state.actions) {
    const c = el('button', 'chip' + (draft.action?.type === a.type ? ' on' : ''), ACTION_SHORT[a.type] || a.type);
    c.type = 'button';
    c.title = a.name;
    c.onclick = () => {
      if (draft.action?.type === a.type) return;
      draft.action = { type: a.type };
      if (a.type === 'macro') draft.action.steps = '';
      renderActionChips();
      updatePreview();
    };
    box.append(c);
  }
  const def = state.actions.find((a) => a.type === draft.action?.type);
  const fieldsBox = $('#actionFields');
  if (draft.action?.type === 'macro') {
    fieldsBox.innerHTML = '';
    const steps = textToSteps(draft.action.steps);
    const row = el('div', 'f-row');
    const go = el('button', 'mini-btn', 'edit steps →'); go.type = 'button';
    go.onclick = () => openMacro({ button: collectDraft(), pageIdx: state.page, slot: editSlot, from: 'editor',
      onSave: (action) => { draft.action = action; renderActionChips(); updatePreview(); } });
    row.append(span('f-label', 'steps'), span('f-text', steps.length ? steps.map((s) => (VERBS[s.verb]?.label || s.verb)).slice(0, 5).join(' → ') + (steps.length > 5 ? ' …' : '') : 'no steps yet'), go);
    const row2 = el('div', 'f-row');
    row2.append(span('f-label', 'on error'), span('f-text', 'stop at first failed step'), toggleEl(draft.action.stopOnError !== false, (v) => { draft.action.stopOnError = v; }));
    fieldsBox.append(row, row2);
    fieldsBox.hidden = false;
    return;
  }
  renderFields(fieldsBox, def?.fields || [], draft.action || {});
  if (draft.action?.type === 'command') {
    const r = el('div', 'f-row');
    const t = span('f-text dim');
    t.append('exit 0 → ', span('c-green', '✓'), ' else ', span('c-red', '✗'));
    r.append(span('f-label', 'result'), t);
    fieldsBox.append(r);
  }
  if (def?.help && draft.action?.type !== 'command') fieldsBox.append(el('div', 'note', def.help.toLowerCase()));
  fieldsBox.hidden = !fieldsBox.children.length;
}

function toggleEl(on, onChange) {
  const t = el('button', 'toggle' + (on ? ' on' : ''));
  t.type = 'button';
  t.onclick = () => { t.classList.toggle('on'); onChange?.(t.classList.contains('on')); };
  return t;
}

function renderLiveChips() {
  const box = $('#liveChips');
  box.innerHTML = '';
  const opts = [{ type: '', name: 'none' }, ...state.tileTypes];
  const short = { '': 'none', clock: 'clock', cpu: 'cpu', memory: 'ram', git: 'git', http: 'server', command: 'cmd' };
  for (const t of opts) {
    const c = el('button', 'chip' + ((draft.live?.type || '') === t.type ? ' on' : ''), short[t.type] ?? t.type);
    c.type = 'button';
    c.title = t.name;
    c.onclick = () => {
      draft.live = t.type ? { type: t.type } : undefined;
      if (t.type === 'git' && draft.span !== 2) { draft.span = 2; renderSpan(); }
      renderLiveChips(); updatePreview();
    };
    box.append(c);
  }
  const def = state.tileTypes.find((t) => t.type === draft.live?.type);
  const lf = $('#liveFields');
  if (!def) { lf.innerHTML = ''; lf.hidden = true; return; }
  const fields = [...def.fields, { key: 'interval', label: 'every', type: 'number', placeholder: `${def.defaultInterval} s (min ${def.minInterval})` }];
  renderFields(lf, fields, draft.live || {});
  if (def.help) lf.append(el('div', 'note', def.help.toLowerCase()));
  lf.hidden = false;
}

function renderFields(box, fields, values) {
  box.innerHTML = '';
  for (const field of fields) {
    const row = el('div', 'f-row');
    const lab = span('f-label', FIELD_LABEL[field.key] || field.label.toLowerCase().split(/\s/)[0]);
    lab.title = field.label;
    const val = values[field.key] ?? field.default ?? '';
    let input;
    if (field.type === 'select' || field.type === 'page') {
      const opts = field.type === 'page' ? deck().pages.map((p) => ({ value: p.id, label: p.name })) : field.options;
      input = el('div', 'chips');
      input.dataset.key = field.key;
      input.dataset.kind = 'chips';
      input.dataset.value = val || opts[0]?.value || '';
      for (const o of opts) {
        const c = el('button', 'chip' + (input.dataset.value === o.value ? ' on' : ''), OPTION_LABEL[o.value] || o.label.toLowerCase());
        c.type = 'button';
        c.onclick = () => { input.dataset.value = o.value; for (const x of input.children) x.classList.toggle('on', x === c); updatePreview(); };
        input.append(c);
      }
      row.classList.add('top');
    } else if (field.type === 'checkbox') {
      input = toggleEl(!!val);
      input.dataset.key = field.key;
      input.dataset.kind = 'checkbox';
      row.append(lab, span('f-text', field.label.toLowerCase()), input);
      box.append(row);
      continue;
    } else if (field.type === 'textarea') {
      input = el('textarea', 'f-input'); input.rows = 1; input.value = val;
      row.classList.add('top');
      const fit = () => { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight + 2) + 'px'; };
      input.addEventListener('input', fit);
      requestAnimationFrame(fit);
    } else {
      input = el('input', 'f-input');
      input.type = field.type === 'number' ? 'number' : 'text';
      input.value = val;
    }
    if (field.type !== 'select' && field.type !== 'page') {
      input.autocapitalize = 'off'; input.spellcheck = false;
      input.dataset.key = field.key;
      input.dataset.kind = field.type;
      input.placeholder = field.placeholder || field.label.toLowerCase();
      input.setAttribute('aria-label', field.label);
      input.addEventListener('input', updatePreview);
    }
    row.append(lab, input);
    box.append(row);
  }
}

function collectFields(box, out) {
  for (const input of box.querySelectorAll('[data-key]')) {
    const k = input.dataset.key;
    if (input.dataset.kind === 'checkbox') out[k] = input.classList.contains('on');
    else if (input.dataset.kind === 'chips') out[k] = input.dataset.value;
    else if (input.dataset.kind === 'number') { if (input.value !== '') out[k] = Number(input.value); }
    else out[k] = input.value;
  }
  return out;
}

function collectDraft() {
  const f = $('#editorForm');
  const type = draft.action?.type || 'hotkey';
  const action = type === 'macro' ? { ...draft.action } : collectFields($('#actionFields'), { type });
  const b = { ...draft, label: f.label.value.trim(), action };
  if (draft.live?.type) b.live = collectFields($('#liveFields'), { type: draft.live.type }); else delete b.live;
  if (b.span !== 2) delete b.span;
  if (b.haptic !== false) delete b.haptic;
  return b;
}

function validate(b) {
  const def = state.actions.find((a) => a.type === b.action.type);
  if (b.action.type === 'macro') return String(b.action.steps || '').trim() ? null : 'add at least one step (edit steps →)';
  const missing = def?.fields.find((fl) => fl.required && !String(b.action[fl.key] ?? '').trim());
  if (missing) return `"${missing.label.toLowerCase()}" is required`;
  const liveDef = b.live && state.tileTypes.find((t) => t.type === b.live.type);
  const liveMissing = liveDef?.fields.find((fl) => fl.required && !String(b.live[fl.key] ?? '').trim());
  if (liveMissing) return `live: "${liveMissing.label.toLowerCase()}" is required`;
  return null;
}

$('#saveBtn').onclick = () => {
  const b = collectDraft();
  const err = validate(b);
  if (err) return toast(err, true);
  const page = currentPage();
  if (b.span === 2) { // a 2-wide button needs the slot to its right in the same row free
    const cols = deck().grid.cols;
    const right = editSlot + 1;
    if (right % cols === 0) return toast('no room on the right in this row for 2 slots', true);
    if (page.buttons[right] && page.buttons[right].id !== b.id) return toast('move the button on the right first, or use 1 slot', true);
  }
  page.buttons[editSlot] = b;
  saveDeck();
  closeEditor();
  if (state.view !== 'deck') renderAll();
};

$('#deleteBtn').onclick = () => {
  if (!confirm('Delete this button?')) return;
  currentPage().buttons[editSlot] = null;
  saveDeck();
  closeEditor();
  renderAll();
};
$('#moveBtn').onclick = () => {
  state.moveFrom = editSlot;
  state.editing = true;
  $('#editor').hidden = true;
  showView('deck');
};
$('#testBtn').onclick = () => {
  const b = collectDraft();
  if (b.action.type === 'page') return toast('page buttons work on the phone only');
  const err = validate(b);
  if (err) return toast(err, true);
  const rid = newRid();
  const log = $('#editorLog');
  log.hidden = false;
  log.innerHTML = '';
  log.append(el('div', 'head', `▶ test run ${hhmm()}`), el('div', 'ln dim', 'running…'));
  log.scrollIntoView({ block: 'nearest' });
  if (!send({ t: 'test', action: b.action, rid })) { log.lastChild.textContent = '✗ not connected'; return; }
  state.pending.set(rid, {
    onResult: (m) => {
      log.innerHTML = '';
      log.append(el('div', 'head', `▶ test run ${hhmm()}${m.ms != null ? ' · ' + (m.ms / 1000).toFixed(1) + 's' : ''}`));
      if (m.output) for (const l of String(m.output.text).replace(/\s+$/, '').split('\n').slice(-40)) log.append(outLine(l));
      log.append(el('div', 'ln ' + (m.ok ? 'ln-ok' : 'ln-bad'), `${m.ok ? '✓' : '✗'} ${m.message || (m.ok ? 'ok' : 'failed')}`));
      recordStat(draft.id, { last: { ok: m.ok, code: m.output?.code ?? (m.ok ? 0 : 1), ms: m.ms, at: Date.now() } });
      renderMeta();
      vibrate(m.ok ? 15 : [40, 60, 40]);
      log.scrollIntoView({ block: 'nearest' });
    },
  });
};

// ================================================================== pages
function addPage() {
  const name = prompt('Page name', 'page' + (deck().pages.length + 1));
  if (!name) return;
  deck().pages.push({ id: uid(), name: name.slice(0, 30), buttons: [] });
  state.page = deck().pages.length - 1;
  saveDeck(); renderAll();
}

let pageEditIdx = 0;
function openPageEditor(i = state.page) {
  pageEditIdx = i;
  const p = deck().pages[i];
  const f = $('#pageForm');
  $('#pageTitle').textContent = `page ${i + 1}:${p.name.toLowerCase()}`;
  f.name.value = p.name;
  f.apps.value = p.apps || '';
  $('#focusHint').textContent = state.focus.app ? `focused on the pc now: ${state.focus.app}` : 'focus an app on your pc to add it';
  $('#pageDelete').hidden = deck().pages.length <= 1;
  $('#pageEditor').showModal();
}
$('#pageForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = $('#pageForm');
  const p = deck().pages[pageEditIdx];
  p.name = f.name.value.trim().slice(0, 30) || p.name;
  const apps = f.apps.value.split(',').map((a) => a.trim()).filter(Boolean).join(', ');
  if (apps) p.apps = apps; else delete p.apps;
  saveDeck(); $('#pageEditor').close(); renderAll();
});
$('#addFocusedApp').onclick = () => {
  const app = state.focus.app;
  if (!app) return toast('no app detected on the pc yet', true);
  const input = $('#pageForm').apps;
  const list = input.value.split(',').map((a) => a.trim()).filter(Boolean);
  if (!list.some((a) => a.toLowerCase() === app.toLowerCase())) list.push(app);
  input.value = list.join(', ');
};
$('#pageCancel').onclick = () => $('#pageEditor').close();
function movePage(dir) {
  const pages = deck().pages; const i = pageEditIdx; const j = i + dir;
  if (j < 0 || j >= pages.length) return;
  [pages[i], pages[j]] = [pages[j], pages[i]];
  if (state.page === i) state.page = j; else if (state.page === j) state.page = i;
  pageEditIdx = j;
  $('#pageTitle').textContent = `page ${j + 1}:${pages[j].name.toLowerCase()}`;
  saveDeck(); renderAll();
}
$('#pageLeft').onclick = () => movePage(-1);
$('#pageRight').onclick = () => movePage(1);
$('#pageDelete').onclick = () => {
  const p = deck().pages[pageEditIdx];
  if (!confirm(`Delete page "${p.name}" and its buttons?`)) return;
  deck().pages.splice(pageEditIdx, 1);
  state.page = Math.max(0, Math.min(state.page, deck().pages.length - 1));
  saveDeck(); $('#pageEditor').close(); renderAll();
};

// ================================================================== misc
let toastTimer;
function toast(msg, fail = false) {
  const t = $('#toast');
  t.textContent = (fail ? '✗ ' : '') + msg;
  t.className = 'toast show' + (fail ? ' fail' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, fail ? 3500 : 1800);
}

let wakeLock = null;
async function requestWakeLock() {
  if (native) { try { native.keepScreenOn(true); } catch { /* ignore */ } return; }
  try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.onrelease = () => { wakeLock = null; }; } }
  catch { /* needs a secure context */ }
}
function releaseWakeLock() {
  if (native) { try { native.keepScreenOn(false); } catch { /* ignore */ } return; }
  if (wakeLock) { wakeLock.release(); wakeLock = null; }
}

for (const d of $$('dialog')) {
  d.addEventListener('click', (e) => {
    if (e.target !== d) return;
    const r = d.getBoundingClientRect();
    if (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right) d.close();
  });
}

boot();
