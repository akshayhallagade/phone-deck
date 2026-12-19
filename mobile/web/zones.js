'use strict';
// Phone Deck v2: landscape zones (code, git, web, media, display, sys).
// Loaded after app.js and reuses its state, connection, keys and editor.

const Z = {
  on: LS.get('v2', true),
  zone: LS.get('zone', 'code').replace(/^git$/, 'code'),
  stats: [], // last 60 samples
  media: null, mlist: [], arts: {}, msel: LS.get('msel', ''), artPending: '',
  sessions: [],
  screens: [], windows: [],
  obs: null, // OBS status from the agent
  spotify: { status: null, kind: LS.get('spKind', 'mine').replace(/^playlists$/, 'mine'), items: {}, now: null, devices: [], selected: null, mediaTab: LS.get('mediaTab', 'now') },
  lat: {}, // tile key -> [ms...]
  runs: LS.get('runs', []), // {label, ok, ms, code, at}
  out: null, // last output {zone, title, text, ok, code}
  drag: false,
};
// The git and VS code pages are left out (zCode is kept; add 'code' back here to bring it back).
const ZONES = ['media', 'web', 'files', 'focus', 'games', 'display', 'quick', 'sys', 'docker']; // everyday first, then pc controls, then dev
if (Z.zone === 'power') { Z.zone = 'quick'; LS.set('qTab', 'power'); } // power is a tab of quick now
/** Pages shown in the menu: the PC's settings window can hide some. */
const zonesShown = () => { const h = state.settings?.hiddenZones || []; const v = ZONES.filter((z) => !h.includes(z)); return v.length ? v : ZONES; };
if (Z.zone === 'apps') Z.zone = 'web'; // apps opens from the start button now
const PAGE_ONLY = ['settings']; // pages that open on their own, not listed in the menu
if (!ZONES.includes(Z.zone) && !PAGE_ONLY.includes(Z.zone)) Z.zone = 'web'; // a removed page was last open (settings opens from Start)
const SVGNS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => { const e = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const div = (cls, text) => el('div', cls, text);
const fmtTime = (s) => { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const since = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago'; };
const fmtRate = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB/s' : b >= 1024 ? Math.round(b / 1024) + ' KB/s' : Math.round(b) + ' B/s');

// ------------------------------------------------------------------ shell
const root = div('z');
root.id = 'zones';
root.hidden = true;
root.innerHTML = `
  <header class="zbar"><img class="zb-mark" alt=""><button class="zb-host"></button><span class="zb-net"></span><span class="sp"></span>
    <button class="zb-sys"><span class="zb-cpu"></span></button>
    <button class="zb-retry">reconnect</button></header>
  <div class="zbody"><nav class="zrail"></nav><main class="zstage"></main><div class="zgrip"></div><aside class="zctx"></aside></div>
  <div class="zmenu" hidden></div>`;
$('#appScreen').append(root);
const $z = (s) => root.querySelector(s);

/** Settings › integrations jumps here. */
function openObsTab() {
  Z.spotify.mediaTab = 'obs'; LS.set('mediaTab', 'obs');
  if (!zonesActive()) showZones();
  setZone('media');
  obsCall({ op: 'status' });
}
function zonesActive() { return Z.on && !root.hidden; }

function showZones() {
  Z.on = true; LS.set('v2', true);
  root.hidden = false;
  for (const e of $$('#appScreen > .bar, #appScreen > .view, #bottomNav')) e.classList.add('z-off');
  lockOrientation();
  renderZone();
  watch();
}
function hideZones(view) {
  Z.on = false;
  root.hidden = true;
  for (const e of $$('.z-off')) e.classList.remove('z-off');
  if (native?.setOrientation) try { native.setOrientation('auto'); } catch { /* old app */ }
  showView(view || 'deck');
  watch();
}
function lockOrientation() {
  if (!native?.setOrientation) return;
  try { native.setOrientation(LS.get('zLand', true) ? 'landscape' : 'auto'); } catch { /* older app */ }
}

// ------------------------------------------------------------------ animations (off when Android's "remove animations" is on)
const MOTION = !matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Count a number from its last shown value to the new one (about 0.4 s). */
const tweens = {};
function tween(key, to, draw, ms = 400) {
  const from = tweens[key]?.now ?? to;
  if (tweens[key]) cancelAnimationFrame(tweens[key].raf);
  const t0 = performance.now(); const tw = (tweens[key] = { now: from, raf: 0 });
  const step = (t) => {
    const k = MOTION ? Math.min(1, (t - t0) / ms) : 1;
    tw.now = from + (to - from) * (1 - (1 - k) ** 3);
    draw(tw.now);
    if (k < 1) tw.raf = requestAnimationFrame(step);
  };
  step(t0);
}
/** Fade an album cover in when the picture changed since last time. */
const artSeen = {};
function fadeArt(node, key, url) {
  if (MOTION && url && artSeen[key] !== undefined && artSeen[key] !== url) node.classList.add('art-in');
  artSeen[key] = url;
}
function setZone(z) {
  if (!ZONES.includes(z) && !PAGE_ONLY.includes(z)) return;
  Z.zone = z; LS.set('zone', z);
  const idx = state.deck ? deck().pages.findIndex((p) => p.id === z) : -1;
  if (idx >= 0) { state.page = idx; LS.set('page', idx); }
  renderZone();
  watch();
  if (MOTION) $z('.zstage').animate([{ opacity: 0, transform: 'translateX(14px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
}

/** Tell the PC which live streams this zone needs. */
function watch() {
  if (!state.connected) return;
  const topics = [];
  if (zonesActive()) {
    topics.push('stats');
    if (Z.zone === 'media') topics.push('media', 'sessions');
    if (Z.zone === 'media' && Z.spotify.mediaTab === 'obs') topics.push('obs');
    if (Z.zone === 'display' || Z.zone === 'quick' || Z.zone === 'games') topics.push('windows');
  }
  send({ t: 'watch', topics }, true);
}

function renderRail() {
  const rail = $z('.zrail');
  rail.innerHTML = '';
  const shown = zonesShown();
  if (!shown.includes(Z.zone) && !PAGE_ONLY.includes(Z.zone)) { Z.zone = shown[0]; LS.set('zone', Z.zone); setTimeout(() => { renderZone(); watch(); }); }
  for (const z of shown) {
    const label = { code: 'VS code' }[z] || z; // what the rail shows; the page id stays the same
    const b = el('button', z === Z.zone ? 'on' : '', z === Z.zone ? `[${label}]` : label);
    b.onclick = () => { vibrate(8); Z.manualAt = Date.now(); setZone(z); };
    rail.append(b);
  }
  const start = el('button', 'zstart' + (Z.startOpen ? ' on' : '') + (Z.update ? ' upd' : '')); start.append(iconSvg('grid', 22)); start.ariaLabel = 'apps';
  start.onclick = () => { vibrate(8); Z.startOpen ? startClose() : startOpen(); };
  rail.append(start);
  // keep the open page in view, and fade the bottom edge while more pages hide below
  const fade = () => rail.classList.toggle('more-below', rail.scrollTop + rail.clientHeight < rail.scrollHeight - 4);
  rail.onscroll = fade;
  requestAnimationFrame(() => { rail.querySelector('button.on')?.scrollIntoView({ block: 'center' }); fade(); });
}

function renderBar() {
  const s = Z.stats[Z.stats.length - 1];
  $z('.zb-host').textContent = `${state.connected ? '●' : '○'} ${state.host || 'pc'}`;
  // Route: which address this page was loaded from. 100.x is Tailscale, private ranges are the home Wi-Fi.
  const h = location.hostname;
  const route = /^100\./.test(h) ? 'tailscale' : /^(192\.168|10)\.|^172\.(1[6-9]|2\d|3[01])\./.test(h) ? 'home wi-fi' : h;
  const waiting = !state.connected && state.retry <= 1;
  $z('.zb-net').textContent = state.connected ? (state.latency != null ? `${state.latency}ms` : '')
    : waiting ? 'reconnecting…' : route === 'tailscale' ? 'pc not reachable · tailscale off?' : 'pc not reachable';
  root.classList.toggle('warn', waiting || (state.connected && state.latency > 250));
  const cpuEl = $z('.zb-cpu');
  if (!s) cpuEl.textContent = '';
  else {
    const ram = (100 * s.ram) / s.ramTotal;
    const paint = () => { cpuEl.textContent = `cpu ${cpuEl.dataset.cpu}%  ram ${cpuEl.dataset.ram}%`; };
    if (cpuEl.dataset.cpu == null) { cpuEl.dataset.cpu = Math.round(s.cpu); cpuEl.dataset.ram = Math.round(ram); }
    tween('bar-cpu', s.cpu, (v) => { cpuEl.dataset.cpu = Math.round(v); paint(); });
    tween('bar-ram', ram, (v) => { cpuEl.dataset.ram = Math.round(v); paint(); });
  }
  root.classList.toggle('offline', !state.connected);
  // animated icon while the pc is away: reconnecting, or offline after a few tries
  const mk = $z('.zb-mark'); const want = state.connected ? '' : `/icons/motion/${waiting ? 'm05-reconnect' : 'm06-offline'}.svg`;
  if (mk.getAttribute('src') !== want) { if (want) mk.src = want; else mk.removeAttribute('src'); }
}
// The top bar stays hidden. A quick two-finger tap anywhere shows it for 3 seconds; another hides it.
// (Not a swipe: a swipe from the top edge makes Android show its own bar, and an app can't stop that.)
(() => {
  let t0 = 0; let pts = null; let moved = false; let timer = null;
  const opt = { passive: true, capture: true };
  const hide = () => { clearTimeout(timer); root.classList.remove('showbar'); };
  root.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) { t0 = Date.now(); moved = false; pts = [...e.touches].map((t) => [t.clientX, t.clientY]); }
    else if (e.touches.length > 2) pts = null;
  }, opt);
  root.addEventListener('touchmove', (e) => {
    if (pts && [...e.touches].some((t, i) => pts[i] && Math.hypot(t.clientX - pts[i][0], t.clientY - pts[i][1]) > 20)) moved = true;
  }, opt);
  root.addEventListener('touchend', (e) => {
    if (!pts || e.touches.length) return;
    const tap = !moved && Date.now() - t0 < 300; pts = null;
    if (!tap) return;
    if (root.classList.contains('showbar')) return hide();
    root.classList.add('showbar'); timer = setTimeout(hide, 3000);
  }, opt);
  // On the bar itself: stays open while touched, hides 3s after release, a swipe up closes it now.
  const bar = $z('.zbar'); let by = null;
  bar.addEventListener('touchstart', (e) => { clearTimeout(timer); by = e.touches[0].clientY; }, { passive: true });
  bar.addEventListener('touchmove', (e) => { if (by !== null && e.touches[0].clientY - by < -20) { by = null; hide(); } }, { passive: true });
  bar.addEventListener('touchend', () => { by = null; if (root.classList.contains('showbar')) { clearTimeout(timer); timer = setTimeout(hide, 3000); } }, { passive: true });
})();
// Drag the right panel's left edge to resize it (one width for every page); double-tap the edge to reset.
(() => {
  const grip = $z('.zgrip');
  const setW = (w) => { w = Math.round(Math.min(innerWidth * 0.5, Math.max(140, w))); root.style.setProperty('--ctxw', w + 'px'); return w; };
  // the saved width is set as-is: at start-up the screen may not be landscape yet, so the CSS caps it at half the screen
  if (LS.get('ctxW', 0)) root.style.setProperty('--ctxw', LS.get('ctxW', 0) + 'px');
  root.classList.toggle('ctxhide', !!LS.get('ctxHide', 0)); // hidden or open: one setting for every page
  let w = 0; let moved = false; let lastUp = 0; let x0 = 0; let w0 = 0;
  grip.addEventListener('pointerdown', (e) => {
    grip.setPointerCapture(e.pointerId); grip.classList.add('on'); root.classList.add('ctxdrag'); moved = false; w = 0;
    x0 = e.clientX; w0 = root.classList.contains('ctxhide') ? 0 : $z('.zctx').getBoundingClientRect().width;
  });
  grip.addEventListener('pointermove', (e) => {
    if (!grip.classList.contains('on')) return;
    const dx = x0 - e.clientX;
    if (!moved && Math.abs(dx) < 8) return; // a tap that wobbles a little is still a tap
    const raw = w0 + dx; // move by how far the finger went, so the edge never jumps to the finger
    moved = true; root.classList.toggle('ctxhide', raw < 90); // dragged past the narrowest size: close it
    if (raw >= 90) w = setW(raw);
    requestAnimationFrame(fitTabs);
  });
  const up = () => {
    if (!grip.classList.contains('on')) return;
    grip.classList.remove('on'); root.classList.remove('ctxdrag');
    swallowUntil = Date.now() + 400; // the panel moves under the finger: don't let this touch's click land on a card
    const hid = root.classList.contains('ctxhide');
    LS.set('ctxHide', hid ? 1 : 0);
    if (moved) { if (w) LS.set('ctxW', w); return; }
    if (hid) { root.classList.remove('ctxhide'); LS.set('ctxHide', 0); lastUp = 0; requestAnimationFrame(fitTabs); return; } // tap the strip: open it
    if (Date.now() - lastUp < 350) { root.style.removeProperty('--ctxw'); LS.del('ctxW'); vibrate(10); }
    lastUp = Date.now();
  };
  let swallowUntil = 0;
  addEventListener('click', (e) => { if (Date.now() < swallowUntil && e.target !== grip) { e.stopPropagation(); e.preventDefault(); } }, true);
  // if the end of the drag got lost (another touch came in), the next touch anywhere ends it
  addEventListener('pointerdown', (e) => { if (e.target !== grip) up(); }, true);
  grip.addEventListener('pointerup', up);
  grip.addEventListener('pointercancel', up);
  grip.addEventListener('lostpointercapture', up);
})();
$z('.zb-host').onclick = () => native?.changePc(); // the PC list / pairing screen; keeps this pairing
$z('.zb-sys').onclick = () => setZone('sys');
$z('.zb-retry').onclick = () => { state.retry = 0; connect(); renderBar(); };

function renderZone() {
  if (!zonesActive() || !state.deck) return;
  renderRail();
  renderBar();
  const stage = $z('.zstage');
  const ctx = $z('.zctx');
  // the apps page keeps its search box (and the phone keyboard) while the rest updates
  if (!(Z.zone === 'apps' && Z.appsEl && stage.firstChild === Z.appsEl)) stage.innerHTML = '';
  ctx.innerHTML = '';
  stage.className = 'zstage z-' + Z.zone;
  try { ({  code: zCode, web: zWeb, files: zFiles, focus: zFocus, quick: zQuick, docker: zDocker, games: zGames, settings: zSettings, media: zMedia, display: zDisplay, sys: zSys })[Z.zone](stage, ctx); }
  catch (e) { stage.append(div('dim small pad', 'this page hit an error: ' + e.message + ' · ' + String(e.stack || '').split('\n')[1]?.trim())); console.error(e); }
  fitLabels(stage); fitLabels(ctx);
}

/** Top tab row: tabs that don't fit hide behind a ⋯ menu at the end. The active tabs always stay. */
const TAB_DROP = ['refresh library', 'recent', 'albums', 'following', 'mine', 'obs', 'now playing', 'spotify library']; // first to go first
function fitTabs() {
  const row = $z('.ztabs');
  if (!row) return;
  row.querySelector('.ztabs-more')?.remove();
  const tabs = [...row.querySelectorAll('.chip')];
  for (const b of tabs) b.hidden = false;
  const fits = () => row.scrollWidth <= row.clientWidth + 1;
  if (fits()) return;
  const more = el('button', 'chip ztabs-more', '⋯'); more.ariaLabel = 'more tabs';
  row.append(more);
  const name = (b) => b.textContent || b.ariaLabel;
  const out = [];
  for (const n of TAB_DROP) {
    if (fits()) break;
    const b = tabs.find((t) => name(t) === n && !t.classList.contains('on'));
    if (b) { b.hidden = true; out.unshift(b); }
  }
  more.onclick = () => {
    const bg = div('zdrop-bg'); const menu = div('zdrop');
    const r = more.getBoundingClientRect();
    Object.assign(menu.style, { top: r.bottom + 4 + 'px', right: innerWidth - r.right + 'px' });
    for (const b of out) { const i = el('button', '', name(b)); i.onclick = () => { bg.remove(); b.click(); }; menu.append(i); }
    bg.onclick = (e) => { if (e.target === bg) bg.remove(); };
    bg.append(menu); document.body.append(bg);
  };
}
addEventListener('resize', () => requestAnimationFrame(fitTabs));
document.fonts?.ready.then(() => fitTabs()); // tab widths change once the font loads

// ------------------------------------------------------------------ small widgets
function card(cls) { return div('zcard ' + (cls || '')); }
function head(left, right) {
  const h = div('zh');
  h.append(typeof left === 'string' ? span('', left) : left, typeof right === 'string' ? span('', right || '') : (right || span('')));
  return h;
}

function spark(values, w, h, color, fill, max) {
  const s = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none', class: 'spark' });
  if (values.length < 2) return s;
  const hi = max ?? Math.max(...values, 1); const lo = max != null ? 0 : Math.min(...values, 0);
  const pts = values.map((v, i) => `${(i * w / (values.length - 1)).toFixed(1)},${(h - 1 - ((v - lo) / (hi - lo || 1)) * (h - 2)).toFixed(1)}`).join(' ');
  if (fill) s.append(svgEl('polygon', { points: `0,${h} ${pts} ${w},${h}`, fill: color, 'fill-opacity': '0.12' }));
  s.append(svgEl('polyline', { points: pts, fill: 'none', stroke: color, 'stroke-width': '1.5', 'vector-effect': 'non-scaling-stroke' }));
  return s;
}

function zKey(b, page) {
  const k = keyEl(b, page.id);
  k.classList.add('zkey');
  k.onclick = () => pressButton(b, page, k);
  onLongPress(k, () => {
    const idx = deck().pages.indexOf(page);
    state.page = idx;
    openEditor(page.buttons.indexOf(b));
  });
  return k;
}

/** Keys of a zone's page, in labelled groups laid out side by side (2 rows). */
function keyGroups(page, filter = () => true, rows = 2) {
  const wrap = div('zgroups');
  if (!page) return wrap;
  const groups = [];
  for (const b of page.buttons) {
    if (!b || !filter(b)) continue;
    const g = b.group || 'keys';
    let grp = groups.find((x) => x.name === g);
    if (!grp) groups.push(grp = { name: g, keys: [] });
    grp.keys.push(b);
  }
  for (const g of groups) {
    const cols = Math.max(1, Math.ceil(g.keys.length / rows));
    const box = div('zgroup');
    box.style.flexGrow = cols;
    box.append(div('zh', g.name));
    const grid = div('zgrid');
    grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    grid.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
    for (const b of g.keys) grid.append(zKey(b, page));
    box.append(grid);
    wrap.append(box);
  }
  if (!groups.length) {
    const add = el('button', 'zempty', '+ add a key');
    add.onclick = () => { const idx = deck().pages.indexOf(page); state.page = idx; padButtons(page); openEditor(page.buttons.findIndex((x) => !x)); };
    wrap.append(add);
  }
  return wrap;
}
const zonePage = (z) => state.deck && deck().pages.find((p) => p.id === z);

function fitLabels(scope) {
  requestAnimationFrame(() => {
    for (const lab of scope.querySelectorAll('.key-label')) {
      lab.style.fontSize = '';
      for (let px = parseFloat(getComputedStyle(lab).fontSize); lab.scrollWidth > lab.clientWidth + 0.5 && px > 8.5; px -= 0.5) lab.style.fontSize = px - 0.5 + 'px';
    }
  });
}

/** Last command output for the context panel. */
function outputBox(zone) {
  const o = Z.out;
  const box = div('zout');
  if (!o || (zone && o.zone !== zone)) {
    box.classList.add('empty');
    box.append(span('dim', '$ output of commands you run shows here'));
    return box;
  }
  const lines = String(o.text || '').replace(/\s+$/, '').split('\n').slice(-60);
  box.append(div('ln dim', '$ ' + o.title));
  for (const l of lines) box.append(outLine(l));
  box.append(div('ln ' + (o.ok ? 'ln-ok' : 'ln-bad'), o.ok ? `✓ exit ${o.code ?? 0}${o.ms ? ' · ' + (o.ms / 1000).toFixed(1) + 's' : ''}` : `✗ ${o.code !== undefined ? 'exit ' + o.code : 'failed'}`));
  onLongPress(box, () => copyText(box.innerText));
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
  return box;
}

// ------------------------------------------------------------------ code
function zCode(stage, ctx) {
  const page = zonePage('code');
  const runs = Z.runs;
  const lastRun = runs[runs.length - 1];
  const hero = card('hero');
  const same = lastRun ? runs.filter((r) => r.label === lastRun.label).slice(-10) : [];
  hero.append(head(`last run${lastRun ? ' · ' + lastRun.label : ''}`, same.length > 1 ? `last ${same.length} runs` : ''));
  const row = div('zrow');
  const left = div('hero-l');
  if (lastRun) {
    left.append(div('big ' + (lastRun.ok ? 'c-green' : 'c-red'), lastRun.ok ? 'PASS' : 'FAIL'),
      div('dim small', `${lastRun.ms ? (lastRun.ms / 1000).toFixed(1) + 's · ' : ''}${since(lastRun.at)}`));
  } else left.append(div('big dim', '—'), div('dim small', 'run test or build'));
  const bars = div('bars');
  const maxMs = Math.max(1, ...same.map((r) => r.ms || 0));
  same.forEach((r, i) => {
    const b = div('bar' + (r.ok ? '' : ' fail') + (i === same.length - 1 ? ' last' : ''));
    b.style.height = Math.max(6, (r.ms || 0) / maxMs * 100) + '%';
    bars.append(b);
  });
  row.append(left, bars);
  hero.append(row);
  stage.append(hero, keyGroups(page, (b) => !b.live));

  ctx.append(head(`output${Z.out?.zone === 'code' ? ' · ' + Z.out.title : ''}`, Z.out?.zone === 'code' ? span(Z.out.ok ? 'c-green' : 'c-red', Z.out.ok ? 'PASS' : 'FAIL') : ''), outputBox('code'));
  const git = gitTile();
  if (git?.v) {
    ctx.append(head(`git · ${git.v.value}`, `↑${git.v.ahead || 0} ↓${git.v.behind || 0}`));
    ctx.append(fileList(git.v, 2));
  }
}

function gitTile() {
  for (const p of state.deck ? deck().pages : []) for (const b of p.buttons) if (b?.live?.type === 'git') return { b, p, v: state.tiles[p.id + ':' + b.id] };
  return null;
}
function fileList(v, max = 6) {
  const box = div('files');
  for (const f of (v.files || []).slice(0, max)) {
    const r = div('file');
    r.append(span(f.s === 'A' ? 'c-green' : f.s === 'D' ? 'c-red' : 'c-amber', f.s), span('fname', f.f));
    box.append(r);
  }
  const more = (v.files || []).length - max + (v.more || 0);
  if (more > 0) box.append(div('dim small', `+${more} more`));
  if (!v.changed) box.append(div('dim small', 'working tree clean'));
  return box;
}

// ------------------------------------------------------------------ web
function zWeb(stage, ctx) {
  webRefresh();
  const W = Z.web || (Z.web = { seg: LS.get('webSeg', 'tabs'), path: [] });
  const list = Z.webBrowsers || [];
  const B = list.find((b) => b.id === LS.get('webB', '')) || list.find((b) => b.on) || list[0];
  const prof = B && (B.profiles.find((p) => p.dir === LS.get('webP:' + B.id, '')) || B.profiles[0]);
  const P = prof?.dir;
  const key = (k, text) => { vibrate(8); dispCall({ op: 'webkey', key: k, text }, () => setTimeout(webTabNow, 500)); };

  // ---- address bar: a web address opens it, anything else is searched; it opens in the selected browser
  const bar = div('waddr');
  const inp = el('input', 'asearch'); inp.placeholder = `address or search · opens in ${B ? B.name : 'the browser'}`; inp.autocapitalize = 'off'; inp.autocomplete = 'off'; inp.spellcheck = false;
  inp.enterKeyHint = 'go'; inp.value = Z.webAddr || '';
  inp.oninput = () => { Z.webAddr = inp.value; };
  inp.onfocus = () => { Z.typing = true; }; inp.onblur = () => { setTimeout(() => { Z.typing = false; }, 300); };
  const open = () => {
    const v = inp.value.trim(); if (!v) return;
    vibrate(10); inp.blur();
    dispCall({ op: 'webopen', url: v, b: B?.id, p: P }, (d) => { toast('opened · ' + d.url.replace(/^https?:\/\//, '').slice(0, 40)); Z.webAddr = ''; Z.webAddrOpen = false; webSoon(); renderZone(); });
  };
  inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); open(); } };
  const go = el('button', 'chip on', 'open'); go.onclick = open;
  const shut = el('button', 'chip', '✕'); shut.onclick = () => { vibrate(6); Z.webAddrOpen = false; Z.typing = false; renderZone(); };
  bar.append(inp, go, shut);
  if (Z.webAddrFocus) { Z.webAddrFocus = false; setTimeout(() => inp.focus(), 50); }

  // ---- one chip per browser: green dot = open on the PC; tap to pick it (or open it)
  const strip = div('wbrw');
  // The address bar stays hidden behind this search icon until tapped.
  const sbtn = el('button', 'chip wsearch' + (Z.webAddrOpen ? ' on' : '')); const sic = iconSvg('search', 16); if (sic) sbtn.append(sic);
  sbtn.onclick = () => { vibrate(6); Z.webAddrOpen = !Z.webAddrOpen; Z.webAddrFocus = Z.webAddrOpen; if (!Z.webAddrOpen) Z.typing = false; renderZone(); };
  strip.append(sbtn);
  if (!Z.webBrowsers) for (let i = 0; i < 3; i++) { const s = div('chip skel wbskel'); strip.append(s); }
  for (const b of list) {
    const c = el('button', 'chip wb' + (b === B ? ' on' : '') + (b.on ? ' live' : ''));
    c.append(span('wdot')); if (b.icon) { const im = el('img', 'wbicon'); im.src = b.icon; im.alt = ''; c.append(im); } c.append(span('', b.name));
    c.onclick = () => {
      vibrate(8);
      if (b !== B) { LS.set('webB', b.id); W.path = []; Z.webData = {}; renderZone(); webSoon(); }
    };
    strip.append(c);
  }
  if (B && B.profiles.length > 1) {
    const pc = el('button', 'chip wprof', '👤 ' + (prof?.name || 'profile'));
    pc.onclick = () => appSheet(`${B.name} profile`, (sh, close) => {
      for (const p of B.profiles) {
        const o = el('button', 'aopt' + (p.dir === P ? ' on' : ''), p.name);
        o.onclick = () => { close(); LS.set('webP:' + B.id, p.dir); W.path = []; Z.webData = {}; renderZone(); webSoon(); };
        sh.append(o);
      }
    });
    strip.append(pc);
  }
  function launch(b) {
    dispCall({ op: 'weblaunch', b: b.id, p: LS.get('webP:' + b.id, '') || undefined }, () => { toast(`opening ${b.name}…`); setTimeout(webSoon, 2500); });
  }

  // ---- tabs · bookmarks · downloads of the selected browser
  const D = Z.webData || (Z.webData = {});
  const dls = Array.isArray(D.dl) ? D.dl : [];
  const active = dls.filter((d) => d.state === 0).length;
  const segs = div('wseg');
  for (const [id, label] of [['tabs', `tabs${B?.on && Array.isArray(D.tabs) ? ' · ' + D.tabs.length : ''}`], ['bm', 'bookmarks'], ['dl', active ? `downloads · ${active} ⬇` : 'downloads'], ['sites', 'sites']]) {
    const s = el('button', 'wsegb' + (W.seg === id ? ' on' : '') + (id === 'dl' && active ? ' busy' : ''), label);
    s.onclick = () => { vibrate(6); W.seg = id; LS.set('webSeg', id); Z.webScroll = 0; Z.tabRects = null; renderZone(); webSoon(); };
    segs.append(s);
  }
  const pane = div('wpane');
  const notOpen = (what) => {
    const e = div('wempty'); e.append(div('dim', `${B.name} isn't open on the pc`), div('dim small', what));
    const b = el('button', 'chip on', `open ${B.name}`); b.onclick = () => { vibrate(8); launch(B); }; e.append(b); pane.append(e);
  };
  const skelRow = (n) => { for (let i = 0; i < n; i++) { const r = div('wrow'); const l = div('skel'); l.style.width = 35 + (i * 23) % 50 + '%'; r.append(l); pane.append(r); } };
  if (!B) skelRow(6);
  else if (W.seg === 'tabs') {
    if (!B.on) notOpen('open it to see its tabs here');
    else if (!D.tabs) skelRow(6);
    else if (D.tabs.error) pane.append(div('dim small pad', 'could not read the tabs · ' + D.tabs.error));
    else if (!D.tabs.length) pane.append(div('dim small pad', 'no tabs found (a browser on another desktop may be hidden)'));
    else {
      const wins = [...new Set(D.tabs.map((t) => t.w))];
      wins.forEach((w, wi) => {
        if (wins.length > 1) pane.append(div('wgrp', `window ${wi + 1}`));
        // Cards like Chrome's tab switcher on a phone: a title bar with ✕, and a big preview tile.
        // Moves like it too: cards pop in, swipe sideways (or ✕) flies a card away, the rest slide into place.
        const grid = div('wtabs');
        const seen = {};
        for (const t of D.tabs.filter((x) => x.w === w)) {
          const title = t.t || '(loading)';
          const base = w + '|' + title.replace(/^\(\d+\)\s*/, ''); seen[base] = (seen[base] || 0) + 1;
          const k = base + '|' + seen[base]; // stays the same while other tabs open and close
          if (Z.tabGone?.[k] > Date.now()) continue; // just closed: the PC may still list it for a moment
          const c = div('wtcard' + (t.on ? ' on' : '')); c.dataset.k = k; // a div: a button can't hold the ✕ button
          const bar = div('wtc-bar'); bar.append(span('wtc-t', title));
          const close = (dir = -1) => {
            vibrate(10); (Z.tabGone ||= {})[k] = Date.now() + 4000;
            c.style.transition = 'transform .22s ease-in, opacity .22s'; c.style.transform = `translateX(${dir * 110}%) rotate(${dir * 4}deg)`; c.style.opacity = '0';
            setTimeout(() => renderZone(), MOTION ? 230 : 0); // the others slide into the gap
            dispCall({ op: 'webtabx', b: B.id, w: t.w, i: t.i }, () => setTimeout(webSoon, 300));
          };
          const x = el('button', 'wtc-x', '✕');
          x.onclick = (e) => { e.stopPropagation(); close(-1); };
          bar.append(x);
          let h = 0; for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) % 360; // same tab, same colour
          const body = div('wtc-body'); body.style.setProperty('--h', h);
          if (t.icon) { const im = el('img', 'wtc-ic'); im.src = t.icon; im.alt = ''; body.append(im); } // the site's own icon (from the browser)
          else body.append(span('wtc-l', (title.replace(/^\(\d+\)\s*/, '').match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase()));
          if (t.on) body.append(span('wtc-on', 'showing'));
          c.append(bar, body);
          // swipe sideways to close; a short swipe springs back
          let x0 = null; let y0 = 0; let dx = 0; let swiping = false;
          c.addEventListener('pointerdown', (e) => { x0 = e.clientX; y0 = e.clientY; dx = 0; swiping = false; });
          c.addEventListener('pointermove', (e) => {
            if (x0 === null) return;
            dx = e.clientX - x0;
            if (!swiping && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(e.clientY - y0)) { swiping = true; Z.webTouch = true; c.setPointerCapture(e.pointerId); c.style.transition = 'none'; }
            if (swiping) { c.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`; c.style.opacity = String(Math.max(0.2, 1 - Math.abs(dx) / 260)); }
          });
          const end = () => {
            if (x0 === null) return; x0 = null;
            if (!swiping) return;
            setTimeout(() => { Z.webTouch = false; }, 300);
            if (Math.abs(dx) > 90) close(Math.sign(dx));
            else { c.style.transition = 'transform .25s cubic-bezier(.2,1.4,.4,1), opacity .2s'; c.style.transform = ''; c.style.opacity = ''; }
          };
          c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
          c.onclick = () => {
            if (swiping) return;
            vibrate(8); c.classList.add('opening'); // a quick zoom, like Chrome opening a tab
            dispCall({ op: 'webtabgo', b: B.id, w: t.w, i: t.i }, () => setTimeout(webSoon, 400));
            setTimeout(() => c.classList.remove('opening'), 320);
          };
          grid.append(c);
        }
        pane.append(grid);
        tabsMotion(grid);
      });
    }
  } else if (W.seg === 'sites') { // your important sites: open straight in this browser (it starts if it's closed)
    webSitesPanel(pane, B, P);
  } else if (W.seg === 'bm') {
    if (!B.on) notOpen('bookmarks show while it is open');
    else if (!D.bm) skelRow(8);
    else if (D.bm.error) pane.append(div('dim small pad', D.bm.error));
    else {
      // Walk into the folder the user opened (W.path = folder positions)
      let node = { c: D.bm }; const names = [];
      for (const i of W.path) { const nx = node.c?.[i]; if (!nx?.c) { W.path = []; node = { c: D.bm }; names.length = 0; break; } node = nx; names.push(nx.n); }
      if (names.length) {
        const up = el('button', 'wrow wup', '‹ ' + names.join(' / '));
        up.onclick = () => { vibrate(6); W.path.pop(); Z.webScroll = 0; renderZone(); };
        pane.append(up);
      }
      if (!node.c.length) pane.append(div('dim small pad', 'no bookmarks here'));
      node.c.forEach((x, i) => {
        const r = el('button', 'wrow' + (x.c ? ' wfold' : ''));
        if (x.c) { r.append(span('wic', '📁'), span('wtt', x.n), span('dim small', String(x.c.length))); r.onclick = () => { vibrate(6); W.path.push(i); Z.webScroll = 0; renderZone(); }; }
        else {
          let host = ''; try { host = new URL(x.u).hostname.replace(/^www\./, ''); } catch {}
          r.append(span('wic', '🔖'), span('wtt', x.n), span('dim small wurl', host));
          r.onclick = () => { vibrate(8); dispCall({ op: 'webopen', url: x.u, b: B.id, p: P }, () => { toast('opened ' + (host || x.n)); webSoon(); }); };
        }
        pane.append(r);
      });
    }
  } else {
    if (!D.dl) skelRow(5);
    else if (D.dl.error) pane.append(div('dim small pad', 'could not read downloads · ' + D.dl.error));
    else if (!dls.length) pane.append(div('dim small pad', 'no downloads yet'));
    for (const d of dls) {
      const r = div('wrow wdl' + (d.state === 0 ? ' live' : '') + (d.state > 1 || (d.state === 1 && !d.there) ? ' gone' : ''));
      const top = div('wdl-top'); top.append(span('wtt', d.name));
      const info = div('dim small');
      if (d.state === 0) {
        const sp = Z.dlSpeed?.[d.id] || 0;
        const left = sp > 0 && d.total > d.recv ? Math.round((d.total - d.recv) / sp) : 0;
        info.textContent = `${fmtBytes(d.recv)}${d.total ? ' / ' + fmtBytes(d.total) : ''}${sp ? ` · ${fmtBytes(sp)}/s` : ''}${left ? ` · ${left > 90 ? Math.round(left / 60) + ' min' : left + ' s'} left` : ''}`;
        const barO = div('wbar'); const fill = div('wbar-f'); fill.style.width = (d.total ? Math.min(100, d.recv / d.total * 100) : 30) + '%'; if (!d.total) fill.classList.add('unk');
        r.append(top, barO, info);
      } else {
        info.textContent = d.state === 1 ? `${fmtBytes(d.total || d.recv)} · ${since(d.end || d.start)}${d.there ? '' : ' · deleted'}` : d.state === 2 ? 'cancelled' : 'stopped';
        r.append(top, info);
        if (d.state === 1 && d.there) {
          const acts = div('wdl-act');
          const o = el('button', 'chip', 'open'); o.onclick = () => { vibrate(8); dispCall({ op: 'webdlopen', b: B.id, p: P, id: d.id }, () => toast('opened on the pc')); };
          const f = el('button', 'chip', 'folder'); f.onclick = () => { vibrate(8); dispCall({ op: 'webdlopen', b: B.id, p: P, id: d.id, folder: 1 }, () => toast('folder opened on the pc')); };
          acts.append(o, f); top.append(acts);
        }
      }
      pane.append(r);
    }
  }
  requestAnimationFrame(() => { pane.scrollTop = Z.webScroll || 0; });
  pane.addEventListener('scroll', () => { Z.webScroll = pane.scrollTop; }, { passive: true });
  pane.addEventListener('touchstart', () => { Z.webTouch = true; }, { passive: true });
  pane.addEventListener('touchend', () => { setTimeout(() => { Z.webTouch = false; }, 600); }, { passive: true });
  if (Z.webAddrOpen) stage.append(bar);
  // A video site in front on the pc: a big remote instead of the tab cards ("tabs" goes back)
  if (B?.on && Z.webRemote) {
    const yt = /YouTube/i.test(Z.webTab?.title || state.focus?.title || '');
    const box = div('vremote');
    box.append(div('vr-t', (state.focus?.title || 'video').replace(/ - (Google Chrome|Microsoft​? Edge|Brave|Mozilla Firefox|Opera).*$/i, '')));
    const big = div('vr-main');
    const kb = (icon, label, k, cls = '') => { const b = el('button', 'vr-b ' + cls); b.append(iconSvg(icon, cls ? 30 : 20), span('', label)); b.onclick = () => key(k); return b; };
    big.append(kb('prev', '10 s', yt ? 'j' : 'left'), kb('play', 'play / pause', yt ? 'k' : 'space', 'vr-pp'), kb('next', '10 s', yt ? 'l' : 'right'));
    const row = div('vr-row');
    row.append(kb('volume', 'quieter', 'down'), kb('volume', 'louder', 'up'), kb('x', 'mute', 'm'), kb('box', 'full screen', 'f'));
    if (yt) row.append(kb('prev', 'slower', 'shift+comma'), kb('next', 'faster', 'shift+period'), kb('next', 'next video', 'shift+n'));
    const back = el('button', 'chip', 'show tabs'); back.onclick = () => { vibrate(6); Z.webRemote = false; renderZone(); };
    box.append(big, row, back); stage.append(strip, box);
    return;
  }
  // The picked browser isn't open on the pc: one big button in the middle to open it (the strip above still lists every browser)
  if (B && !B.on && W.seg !== 'sites') {
    const box = div('wnone'); box.append(div('dim small', `${B.name} isn't open on the pc`));
    const btn = el('button', 'wnone-b' + (Z.webOpening === B.id ? ' busy' : ''));
    if (B.icon) { const im = el('img', 'wnicon'); im.src = B.icon; im.alt = ''; btn.append(im); }
    btn.append(span('', Z.webOpening === B.id ? 'opening…' : `open ${B.name}`));
    btn.onclick = () => { vibrate(10); Z.webOpening = B.id; launch(B); renderZone(); setTimeout(() => { Z.webOpening = null; renderZone(); }, 6000); };
    const go = el('button', 'chip', 'or open one of your sites ›'); go.onclick = () => { vibrate(6); W.seg = 'sites'; LS.set('webSeg', 'sites'); renderZone(); };
    box.append(btn, go); stage.append(strip, box);
    return;
  }
  stage.append(strip, segs, pane);

  // ---- right panel: the tab on screen, browser keys, servers, sites
  const t = Z.webTab;
  const tab = card('wtab');
  if (t === undefined) { const l = div('skel'); l.style.width = '70%'; tab.append(l); }
  else if (!t) tab.append(div('dim small', 'no browser window on this desktop'));
  else {
    tab.append(div('wtab-t', t.title || '(no title)'), div('dim small', t.browser));
    const nav = div('zrow wnav');
    for (const [label, k] of [['←', 'alt+left'], ['→', 'alt+right'], ['⟳', 'f5'], ['+', 'ctrl+t']]) { const b = el('button', 'chip', label); b.onclick = () => key(k); nav.append(b); }
    tab.append(nav);
  }
  ctx.append(head('on screen'), tab);

  // Browser keys, grouped: zoom and scroll as one-piece controls, the rest as icon tiles.
  const find = () => appSheet('find on the page', (sh, close) => { const row = nameInput('', (v) => { close(); key('ctrl+f', v); }); row.querySelector('input').placeholder = 'text to find'; row.querySelector('button').textContent = 'find'; sh.append(row); });
  const seg = (label, parts) => {
    const wrap = div('kseg-w'); wrap.append(div('kcap', label));
    const r = div('kseg');
    for (const [txt, k] of parts) { const b = el('button', 'ksegb', txt); b.onclick = () => key(k); r.append(b); }
    wrap.append(r); return wrap;
  };
  const tiles = div('ktiles');
  for (const [ic, label, k] of [['zap', 'hard reload', 'ctrl+shift+r'], ['x', 'close tab', 'ctrl+w'], ['undo', 'reopen', 'ctrl+shift+t'],
    ['search', 'find', find], ['box', 'full screen', 'f11'], ['bug', 'devtools', 'f12']]) {
    const b = el('button', 'ktile'); const svg = iconSvg(ic, 18); if (svg) b.append(svg); b.append(span('', label));
    b.onclick = () => (typeof k === 'function' ? k() : key(k)); tiles.append(b);
  }
  ctx.append(head('keys'), seg('zoom', [['−', 'ctrl+minus'], ['100%', 'ctrl+0'], ['+', 'ctrl+plus']]), seg('scroll', [['⇞ up', 'pageup'], ['⇟ down', 'pagedown']]), tiles);

}
/** Tab cards: slide each card from where it was to where it is now; new cards pop in (staggered the first time). */
function tabsMotion(grid) {
  const before = Z.tabRects || {}; const first = !Z.tabRects || Z.tabRectsSeg !== Z.web?.seg; const now = {};
  requestAnimationFrame(() => {
    const g = grid.getBoundingClientRect();
    [...grid.children].forEach((c, n) => {
      const r = c.getBoundingClientRect(); const k = c.dataset.k; now[k] = { x: r.left - g.left, y: r.top - g.top };
      if (!MOTION) return;
      const was = before[k];
      if (was && !first) {
        const dx = was.x - now[k].x; const dy = was.y - now[k].y;
        if (dx || dy) c.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
      } else c.animate([{ opacity: 0, transform: 'scale(.85) translateY(12px)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: first ? n * 45 : 0, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
    });
    Z.tabRects = now; Z.tabRectsSeg = Z.web?.seg;
  });
}
// ================================================================== files page: a file explorer for the PC
const FS = () => Z.fs || (Z.fs = { path: LS.get('fsPath', ''), back: [], view: LS.get('fsView', 'list'), sort: LS.get('fsSort', 'name'), dirs: {}, icons: {}, busy: {} });
const fsBase = (p) => p.replace(/[\\]+$/, '').split('\\').pop() || p;
const fsUp = (p) => { const t = p.replace(/[\\]+$/, ''); const i = t.lastIndexOf('\\'); return i < 0 || /^[a-z]:$/i.test(t) ? '' : (i === 2 ? t.slice(0, 3) : t.slice(0, i)); };
const fsJoin = (dir, n) => (dir.endsWith('\\') ? dir : dir + '\\') + n;
const fsDate = (t) => { if (!t) return ''; const d = new Date(t); const now = new Date(); return d.toDateString() === now.toDateString() ? d.toTimeString().slice(0, 5) : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' }); };
const fsExt = (n) => { const i = n.lastIndexOf('.'); return i > 0 ? n.slice(i + 1).toLowerCase() : ''; };
const FS_OWN = /^(exe|lnk|ico|url|appref-ms|msc|cpl)$/; // these have their own icon, not one per type
const FS_PIC = /^(jpe?g|png|gif|webp|bmp|heic|mp4|mkv|mov|avi|webm)$/;
/** Which picture to use for a file's icon: shared per type, or its own. */
const fsIconKey = (dir, it, preview) => (it.d ? 'folder' : preview && FS_PIC.test(fsExt(it.n)) ? 'p:' + fsJoin(dir, it.n) : FS_OWN.test(fsExt(it.n)) ? 'f:' + fsJoin(dir, it.n) : 'x:' + fsExt(it.n));

function fsGo(p, push = true) {
  const F = FS();
  if (push && F.path !== p) F.back.push(F.path);
  F.path = p; LS.set('fsPath', p); Z.fsScroll = 0; Z.fsFind = '';
  vibrate(6); renderZone(); fsLoad(p);
}
function fsLoad(p, force) {
  const F = FS(); const key = p || '~home';
  if (F.busy[key] || (!force && F.dirs[key] && Date.now() - F.dirs[key].at < 4000)) return;
  F.busy[key] = true;
  const cb = (d) => { F.busy[key] = false; F.dirs[key] = { at: Date.now(), d }; if (Z.zone === 'files' && F.path === p) renderZone(); };
  cb.onErr = (msg) => { F.busy[key] = false; if (/reconnected|no answer|not connected/.test(msg)) { if (Z.zone === 'files') setTimeout(() => fsLoad(p), 1500); return; } F.dirs[key] = { at: Date.now(), err: msg }; if (Z.zone === 'files' && F.path === p) renderZone(); };
  dispCall(p ? { op: 'fsls', path: p } : { op: 'fshome' }, cb);
}
/** Ask the PC for icons we don't have yet (a few at a time, so the PC stays quick). */
function fsIcons(wanted, size) {
  const F = FS(); const need = [];
  for (const [k, p] of wanted) if (!(k in F.icons) && !F.busy['i:' + k] && need.length < 12) { need.push([k, p]); F.busy['i:' + k] = true; }
  if (!need.length) return;
  const preview = need[0][0].startsWith('p:');
  const list = need.filter(([k]) => k.startsWith('p:') === preview);
  for (const [k] of need) if (!list.find((x) => x[0] === k)) F.busy['i:' + k] = false;
  const cb = (d) => {
    list.forEach(([k], i) => { F.icons[k] = d[i] || ''; F.busy['i:' + k] = false; });
    if (Z.zone === 'files') { for (const im of document.querySelectorAll('.fic[data-k]')) { const v = F.icons[im.dataset.k]; if (v && !im.src) { im.src = v; im.parentElement.classList.add('has'); } } fsIcons(wanted, size); }
  };
  cb.onErr = () => list.forEach(([k]) => { F.icons[k] = ''; F.busy['i:' + k] = false; });
  dispCall({ op: 'fsicons', paths: list.map((x) => x[1]), size: preview ? 128 : size, preview }, cb);
}
function fsIconEl(key, fallback) {
  const F = FS(); const box = div('ficon' + (F.icons[key] ? ' has' : '')); box.dataset.f = fallback;
  const im = el('img', 'fic'); im.alt = ''; im.dataset.k = key; if (F.icons[key]) im.src = F.icons[key];
  box.append(im, span('ffb', fallback)); return box;
}

/** Hold a file or folder: a card with its icon and details, then the actions as icon tiles. */
function fsMenu(p, isDir, name) {
  const dir = fsUp(p) || p; const F = FS();
  const it = F.dirs[dir]?.d?.items?.find((x) => x.n === name) || { n: name, d: isDir };
  const done = (msg) => () => { toast(msg); fsLoad(F.path, true); };
  appSheet('', (sh, close) => {
    sh.classList.add('fmenu'); sh.querySelector('.alabel')?.remove();
    // header: big icon, name, what it is
    const head = div('fmh'); const k = fsIconKey(dir, it, false);
    const info = div('fmh-t');
    const ext = (name.match(/\.([^.]+)$/) || [])[1];
    info.append(div('fmh-n', name), div('fmh-d', [isDir ? 'folder' : (ext ? ext.toUpperCase() + ' file' : 'file'), !isDir && it.s != null ? fmtBytes(it.s) : '', it.m ? fsDate(it.m) : ''].filter(Boolean).join(' · ')), div('fmh-p', dir));
    head.append(fsIconEl(k, isDir ? '📁' : '📄'), info); sh.append(head);
    fsIcons([[k, isDir ? (p) : p]], 64);
    // actions
    const grid = div('fmg');
    const tile = (icon, label, fn, cls = '') => {
      const b = el('button', 'fmt ' + cls); b.append(iconSvg(icon, 20), span('fmt-l', label));
      b.onclick = () => { vibrate(8); close(); fn(); }; grid.append(b);
    };
    if (isDir) tile('folder', 'open', () => fsGo(p), 'main');
    else tile('play', 'open on pc', () => dispCall({ op: 'fsopen', path: p }, () => toast('opened on the pc')), 'main');
    if (!isDir) tile('download', 'to phone', () => fsDownload(p), 'main');
    if (!isDir) tile('grid', 'open with…', () => dispCall({ op: 'fsopenwith', path: p }, () => toast('pick the app on the pc')));
    tile('monitor', 'in Explorer', () => dispCall({ op: 'fsexplore', path: p, select: 1 }, () => toast('shown in Explorer')));
    tile('copy', 'copy', () => { Z.fsClip = { cut: false, paths: [p] }; toast('copied · open a folder and tap 📋'); renderZone(); });
    tile('move', 'cut', () => { Z.fsClip = { cut: true, paths: [p] }; toast('cut · open a folder and tap 📋'); renderZone(); });
    tile('edit', 'rename', () => appSheet('rename', (s2, c2) => { const row = nameInput(name, (v) => { c2(); dispCall({ op: 'fsrename', path: p, name: v }, done('renamed')); }); row.querySelector('input').placeholder = 'new name'; row.querySelector('input').maxLength = 200; row.querySelector('button').textContent = 'rename'; s2.append(row); }));
    tile('clipboard', 'copy path', () => dispCall({ op: 'fscopypath', path: p }, () => toast('path copied on the pc')));
    if (isDir) {
      const pins = LS.get('fsPins', []); const pinned = pins.includes(p);
      tile('pin', pinned ? 'unpin' : 'pin to side', () => { LS.set('fsPins', pinned ? pins.filter((x) => x !== p) : [...pins, p].slice(-12)); renderZone(); });
    }
    sh.append(grid);
    // delete: asks first in its own box; it goes to the Recycle Bin
    const del = el('button', 'fmdel'); del.append(iconSvg('trash', 16), span('', 'delete'));
    del.onclick = () => { vibrate(10); close(); fsConfirmDelete(p, isDir, name, k, done); };
    sh.append(del);
  });
}
/** "Delete this?" box: what will go, that it goes to the Recycle Bin, and cancel / delete buttons. */
function fsConfirmDelete(p, isDir, name, k, done) {
  appSheet('', (sh, close) => {
    sh.classList.add('fconf'); sh.querySelector('.alabel')?.remove();
    const ic = div('fconf-i'); ic.append(iconSvg('trash', 26));
    const what = div('fconf-f'); what.append(fsIconEl(k, isDir ? '📁' : '📄'), span('fconf-n', name));
    sh.append(ic, div('fconf-t', `Delete this ${isDir ? 'folder' : 'file'}?`), what,
      div('fconf-m', isDir ? 'The folder and everything inside it will go to the Recycle Bin on the PC. You can restore it from there.' : 'It will go to the Recycle Bin on the PC. You can restore it from there.'));
    const row = div('fconf-b');
    const no = el('button', 'fconf-no', 'cancel'); no.onclick = close;
    const yes = el('button', 'fconf-yes'); yes.append(iconSvg('trash', 15), span('', 'delete'));
    yes.onclick = () => { vibrate(15); close(); dispCall({ op: 'fsdelete', path: p }, done('moved to the Recycle Bin')); };
    row.append(no, yes); sh.append(row);
  });
}
function fsDownload(p) {
  dispCall({ op: 'fsget', path: p }, (d) => { toast('downloading ' + d.name.slice(0, 30) + ' · see the notification bar'); location.assign(`${location.origin}/api/file/${encodeURIComponent(d.name)}?k=${d.k}`); });
}
/** Phone files into the PC folder on screen, one after another, with progress. */
function fsUpload(dir) {
  const pick = el('input'); pick.type = 'file'; pick.multiple = true; pick.style.display = 'none'; document.body.append(pick);
  pick.onchange = async () => {
    const files = [...pick.files]; pick.remove(); if (!files.length) return;
    let n = 0;
    for (const f of files) {
      n++;
      const k = await new Promise((res) => { const cb = (d) => res(d.k); cb.onErr = (m) => { toast(m, true); res(null); }; dispCall({ op: 'fsput', path: dir }, cb); });
      if (!k) return;
      const ok = await new Promise((res) => {
        const x = new XMLHttpRequest();
        x.open('POST', `/api/upload?k=${k}&name=${encodeURIComponent(f.name)}`);
        x.upload.onprogress = (e) => { if (e.lengthComputable) Z.fsUp = `uploading ${files.length > 1 ? n + '/' + files.length + ' · ' : ''}${Math.round(e.loaded / e.total * 100)}%`; fsUpShow(); };
        x.onload = () => res(x.status === 200); x.onerror = () => res(false);
        x.send(f);
      });
      if (!ok) { Z.fsUp = null; fsUpShow(); return toast(`couldn't send ${f.name}`, true); }
    }
    Z.fsUp = null; fsUpShow(); toast(`sent ${files.length} file${files.length > 1 ? 's' : ''} to the pc`); fsLoad(dir, true);
  };
  pick.click();
}
/** The upload progress line under the toolbar (updated in place, no full redraw). */
function fsUpShow() {
  let bar = document.querySelector('.fup');
  if (!Z.fsUp) return bar?.remove();
  if (!bar) { bar = div('fup'); document.querySelector('.ftool')?.after(bar); }
  bar.textContent = Z.fsUp;
}
function fsNewFolder(dir) {
  appSheet('new folder', (sh, close) => {
    const row = nameInput('New folder', (v) => { close(); dispCall({ op: 'fsmkdir', path: dir, name: v }, () => { toast('folder made'); fsLoad(dir, true); }); });
    row.querySelector('button').textContent = 'make'; sh.append(row);
  });
}
function fsPaste(dir) {
  const c = Z.fsClip; if (!c) return;
  vibrate(10); toast(c.cut ? 'moving…' : 'copying…');
  const cb = (d) => { toast(`${c.cut ? 'moved' : 'copied'} ${d.done.length ? fsBase(d.done[0]) : ''}`); if (c.cut) Z.fsClip = null; for (const k of Object.keys(FS().dirs)) FS().dirs[k].at = 0; fsLoad(dir, true); renderZone(); };
  dispCall({ op: 'fspaste', path: dir, paths: c.paths, cut: c.cut }, cb);
}

function zFiles(stage, ctx) {
  const F = FS(); const key = F.path || '~home'; const cur = F.dirs[key];
  if (!cur || Date.now() - cur.at > 4000) fsLoad(F.path);
  const home = (F.dirs['~home'] || {}).d;
  if (!home) fsLoad('');

  // ---- left: places like Explorer's side panel
  const nav = div('fnav');
  const navItem = (label, p, ic) => {
    const b = el('button', 'fnavb' + (F.path === p ? ' on' : '')); b.append(span('fnic', ic), span('fnt', label));
    b.onclick = () => fsGo(p); nav.append(b);
  };
  navItem('Home', '', '⌂');
  const PIC = { desktop: '🖥', downloads: '⬇', documents: '📄', pictures: '🖼', music: '🎵', videos: '🎬', home: '👤' };
  if (home) {
    for (const pl of home.places || []) if (pl.id !== 'home') navItem(pl.name, pl.path, PIC[pl.id] || '📁');
    for (const pp of LS.get('fsPins', [])) navItem(fsBase(pp), pp, '📌');
    nav.append(div('fnavh', 'This PC'));
    for (const d of home.drives || []) navItem(d.name, d.path, '💽');
  } else for (let i = 0; i < 7; i++) { const s = div('skel fnskel'); nav.append(s); }

  // ---- toolbar: back, up, path, view, sort
  const main = div('fmain');
  const tb = div('ftool');
  const btn = (txt, on, fn, cls = '') => { const b = el('button', 'chip ' + cls, txt); b.disabled = !on; b.onclick = fn; return b; };
  tb.append(btn('←', F.back.length, () => { const p = F.back.pop(); fsGo(p, false); }), btn('↑', !!F.path, () => fsGo(fsUp(F.path))));
  const crumbs = div('fcrumbs');
  const parts = F.path ? F.path.replace(/[\\]+$/, '').split('\\') : [];
  const c0 = el('button', 'fcr', 'This PC'); c0.onclick = () => fsGo(''); crumbs.append(c0);
  parts.forEach((pt, i) => {
    crumbs.append(span('fsep', '›'));
    const p = i === 0 ? pt + '\\' : parts.slice(0, i + 1).join('\\');
    const c = el('button', 'fcr' + (i === parts.length - 1 ? ' on' : ''), pt); c.onclick = () => fsGo(p); crumbs.append(c);
  });
  requestAnimationFrame(() => { crumbs.scrollLeft = crumbs.scrollWidth; });
  tb.append(crumbs);
  if (F.path) {
    tb.append(btn('🔍', true, () => { Z.fsSearchOpen = !Z.fsSearchOpen; Z.fsQ = ''; Z.fsRes = null; renderZone(); }, Z.fsSearchOpen ? 'on' : ''));
    if (Z.fsClip) tb.append(btn(`📋 ${Z.fsClip.cut ? 'move' : 'paste'} here`, true, () => fsPaste(F.path), 'on'));
    tb.append(btn('＋', true, () => fsNewFolder(F.path)));
    tb.append(btn('⬆', true, () => fsUpload(F.path)));
    tb.append(btn(F.view === 'grid' ? '☰' : '▦', true, () => { F.view = F.view === 'grid' ? 'list' : 'grid'; LS.set('fsView', F.view); renderZone(); }, 'fview'));
    const SORTS = { name: 'name', date: 'date', size: 'size', type: 'type' };
    tb.append(btn('⇅ ' + SORTS[F.sort], true, () => appSheet('sort by', (sh, close) => {
      for (const k of Object.keys(SORTS)) { const o = el('button', 'aopt' + (F.sort === k ? ' on' : ''), SORTS[k]); o.onclick = () => { close(); F.sort = k; LS.set('fsSort', k); renderZone(); }; sh.append(o); }
    })));
  }
  main.append(tb);
  if (F.path && Z.fsSearchOpen) {
    const sr = div('fsearch');
    const q = el('input', 'asearch'); q.placeholder = `search in ${fsBase(F.path)} and below`; q.value = Z.fsQ || ''; q.enterKeyHint = 'search'; q.autocapitalize = 'off';
    q.onfocus = () => { Z.typing = true; }; q.onblur = () => setTimeout(() => { Z.typing = false; }, 300);
    const go = () => {
      const v = q.value.trim(); if (!v) return; Z.fsQ = v; Z.fsRes = 'busy'; q.blur(); renderZone();
      const cb = (d) => { Z.fsRes = d; renderZone(); }; cb.onErr = (msg) => { Z.fsRes = { items: [], err: msg }; renderZone(); };
      dispCall({ op: 'fssearch', path: F.path, q: v }, cb);
    };
    q.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
    const b = el('button', 'chip on', 'search'); b.onclick = go;
    sr.append(q, b); main.append(sr);
    if (!Z.fsQ) setTimeout(() => q.focus(), 50);
  }

  const pane = div('fpane' + (F.view === 'grid' && F.path && !(Z.fsSearchOpen && Z.fsRes) ? ' grid' : '')); // search results are always a list
  const wanted = [];
  if (F.path && Z.fsSearchOpen && Z.fsRes) {
    if (Z.fsRes === 'busy') { pane.append(div('fempty', 'searching…')); }
    else {
      if (Z.fsRes.err) pane.append(div('fempty', Z.fsRes.err));
      else if (!Z.fsRes.items.length) pane.append(div('fempty', `nothing called “${Z.fsQ}” here`));
      for (const it of Z.fsRes.items) {
        const p = fsJoin(it.dir, it.n); const k = fsIconKey(it.dir, it, false); wanted.push([k, it.d ? it.dir : p]);
        const row = el('button', 'frow'); const where = div('fwhere'); where.append(span('fn', it.n), span('dim small', it.dir.slice(F.path.length).replace(/^\\/, '') || '(this folder)'));
        row.append(fsIconEl(k, it.d ? '📁' : '📄'), where);
        holdTap(row, () => { if (it.d) { Z.fsSearchOpen = false; fsGo(p); } else { vibrate(8); dispCall({ op: 'fsopen', path: p }, () => toast('opened on the pc · ' + it.n.slice(0, 34))); } }, () => fsMenu(p, it.d, it.n));
        pane.append(row);
      }
      if (Z.fsRes.partial || Z.fsRes.items?.length >= 200) pane.append(div('dim small pad', 'showing what was found in 8 seconds · search a smaller folder for more'));
    }
  } else if (!F.path) {
    // ---- Home: your folders, drives and recent files
    if (!home) { for (let i = 0; i < 6; i++) pane.append(div('frow skel-row skel')); }
    else {
      pane.append(div('fhead', 'quick access'));
      const qa = div('fqa');
      for (const pl of home.places) { const t = el('button', 'fqt'); t.append(span('fqi', PIC[pl.id] || '📁'), span('fqn', pl.name)); t.onclick = () => fsGo(pl.path); qa.append(t); }
      pane.append(qa, div('fhead', 'this pc'));
      const dv = div('fdrives');
      for (const d of home.drives) {
        const t = el('button', 'fdrive'); const used = d.size ? 1 - d.free / d.size : 0;
        const bar = div('fdbar'); const fill = div('fdfill' + (used > 0.9 ? ' full' : '')); fill.style.width = Math.round(used * 100) + '%'; bar.append(fill);
        t.append(span('fdi', '💽'), div('fdt', d.name), bar, div('dim small', `${fmtBytes(d.free)} free of ${fmtBytes(d.size)}`));
        t.onclick = () => fsGo(d.path); dv.append(t);
      }
      pane.append(dv, div('fhead', 'recent files'));
      if (!home.recent.length) pane.append(div('dim small pad', 'nothing opened lately'));
      for (const r of home.recent) {
        const row = el('button', 'frow'); const k = 'f:' + r.path; wanted.push([k, r.path]);
        row.append(fsIconEl(k, '📄'), span('fn', r.name), span('fd dim', fsDate(r.m)));
        row.onclick = () => { vibrate(8); dispCall({ op: 'fsopen', path: r.path }, () => toast('opened on the pc · ' + r.name.slice(0, 30))); };
        pane.append(row);
      }
    }
  } else if (!cur || cur.d?.path === undefined && !cur.err) {
    for (let i = 0; i < 10; i++) { const r = div('frow'); const l = div('skel'); l.style.width = 30 + (i * 17) % 45 + '%'; r.append(div('ficon skel'), l); pane.append(r); }
  } else if (cur.err) {
    pane.append(div('fempty', "can't open this folder · " + cur.err));
  } else {
    const items = cur.d.items.slice();
    const by = { name: (a, b) => a.n.localeCompare(b.n, undefined, { numeric: true, sensitivity: 'base' }), date: (a, b) => b.m - a.m, size: (a, b) => b.s - a.s, type: (a, b) => fsExt(a.n).localeCompare(fsExt(b.n)) || a.n.localeCompare(b.n) }[F.sort];
    items.sort((a, b) => (b.d - a.d) || by(a, b)); // folders first, like Explorer
    if (!items.length) pane.append(div('fempty', 'this folder is empty'));
    const grid = F.view === 'grid';
    for (const it of items.slice(0, 600)) {
      const p = fsJoin(F.path, it.n); const k = fsIconKey(F.path, it, grid);
      if (wanted.length < 200) wanted.push([k, it.d ? F.path : p]);
      const row = el('button', grid ? 'ftile' + (k.startsWith('p:') ? ' pic' : '') : 'frow');
      const ic = fsIconEl(k, it.d ? '📁' : '📄');
      if (grid) row.append(ic, span('fn', it.n));
      else row.append(ic, span('fn', it.n), span('fd dim', fsDate(it.m)), span('fs dim', it.d ? '' : fmtBytes(it.s)));
      if (Z.fsClip?.paths.includes(p) && Z.fsClip.cut) row.classList.add('cut');
      holdTap(row, () => {
        if (it.d) return fsGo(p);
        vibrate(8); row.classList.add('opening'); setTimeout(() => row.classList.remove('opening'), 400);
        dispCall({ op: 'fsopen', path: p }, () => toast('opened on the pc · ' + it.n.slice(0, 34)));
      }, () => fsMenu(p, it.d, it.n));
      pane.append(row);
    }
    if (items.length > 600 || cur.d.more) pane.append(div('dim small pad', `showing the first ${Math.min(600, items.length)} items`));
  }
  requestAnimationFrame(() => { pane.scrollTop = Z.fsScroll || 0; });
  pane.addEventListener('scroll', () => { Z.fsScroll = pane.scrollTop; }, { passive: true });
  main.append(pane);
  const body = div('fbody'); body.append(nav, main); stage.append(body);
  // folder icon: ask with any folder path (they all share it)
  // (asked with an ordinary folder inside this one: special folders like Desktop have their own icons)
  const fw = wanted.filter(([k]) => k !== 'folder'); const sub = F.path && cur?.d?.items.find((x) => x.d);
  if (!('folder' in F.icons) && sub) fw.unshift(['folder', fsJoin(F.path, sub.n)]);
  setTimeout(() => fsIcons(fw.filter(([k]) => !k.startsWith('p:')), 32), 0);
  setTimeout(() => fsIcons(fw.filter(([k]) => k.startsWith('p:')), 32), 300);

  // ---- right panel: about this folder
  ctx.append(head('this folder'));
  const info = card('finfo');
  if (!F.path) info.append(div('ftitle', 'This PC'), div('dim small', home ? `${home.drives.length} drives · ${home.places.length} folders` : '…'));
  else {
    info.append(div('ftitle', fsBase(F.path)));
    if (cur?.d) {
      const its = cur.d.items; const nd = its.filter((x) => x.d).length; const nf = its.length - nd;
      info.append(div('dim small', `${nd} folders · ${nf} files${nf ? ' · ' + fmtBytes(its.reduce((a, x) => a + x.s, 0)) : ''}`));
    }
    const ex = el('button', 'chip', 'show on the pc ↗'); ex.onclick = () => { vibrate(8); dispCall({ op: 'fsexplore', path: F.path }, () => toast('opened in Explorer on the pc')); };
    info.append(ex);
  }
  ctx.append(info, div('dim small', 'tap a folder to open it · tap a file to open it on the pc'));
}

/** A browser's sites: shown now, and kept on the phone so the next start shows them at once (then refreshed). */
function sitesKeep(id, l) {
  (Z.webSitesBy || (Z.webSitesBy = {}))[id] = l; Z.webSites = l;
  try { LS.set('webSites:' + id, l); } catch { /* phone storage full: just not kept */ }
}
/** Right panel: your favourite sites (tap to open, hold to remove). */
function webSitesPanel(ctx, B, P) {
  const add = el('button', 'nlink', '+ add');
  add.onclick = () => appSheet('add a site', (sh, close) => { const row = nameInput('', (v) => { close(); dispCall({ op: 'webadd', url: v, b: B?.id, p: P }, (l) => { sitesKeep(B?.id, l); renderZone(); toast('added'); }); }); row.querySelector('input').placeholder = 'github.com'; row.querySelector('button').textContent = 'add'; sh.append(row); });
  ctx.append(head(`sites${B ? ' · open in ' + B.name : ''}`, add));
  const grid = div('wsites wsites-big');
  if (!Z.webSites) for (let i = 0; i < 6; i++) grid.append(div('wsite skel-site skel'));
  for (const x of Z.webSites || []) {
    const b = el('button', 'wsite');
    const ic = div('wicon');
    if (x.icon) { const im = el('img'); im.src = x.icon; im.alt = ''; ic.append(im); } else ic.textContent = (x.name[0] || '?').toUpperCase();
    b.append(ic, span('wname', x.name));
    holdTap(b, () => { vibrate(8); dispCall({ op: 'webopen', url: x.url, b: B?.id, p: P }, () => toast('opened ' + x.name)); },
      () => appSheet(x.name, (sh, close) => {
        sh.append(div('dim small', x.url));
        const del = el('button', 'wclose', 'remove from sites'); del.onclick = () => { close(); dispCall({ op: 'webdel', url: x.url, b: B?.id, p: P }, (l) => { sitesKeep(B?.id, l); renderZone(); }); };
        sh.append(del);
      }));
    grid.append(b);
  }
  if (Z.webSites && !Z.webSites.length) grid.append(div('dim small pad', 'no sites yet · tap + add'));
  ctx.append(grid, div('dim small', 'tap to open · hold to remove'));
}
/** Redraw the web page only when something really changed, and never mid-typing or mid-swipe. */
function webDraw(changed) { if (changed && Z.zone === 'web' && !Z.typing && !Z.webTouch && !Z.drag) renderZone(); }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Keep asking while the web page is open (each part keeps its own pace inside webRefresh).
setInterval(() => { if (Z.zone === 'web' && zonesActive() && document.visibilityState === 'visible') webRefresh(); }, 1000);
/** Ask for fresh data right away (after an action). */
function webSoon() { Z.webAt = {}; webRefresh(); }
/** Keep the web page's live parts fresh. Each part has its own pace; slow ones never pile up. */
function webRefresh() {
  const now = Date.now(); const at = Z.webAt || (Z.webAt = {}); const busy = Z.webBusy || (Z.webBusy = {});
  const every = (k, ms, op, done) => {
    if (busy[k] || now - (at[k] || 0) < ms) return;
    busy[k] = true; at[k] = now; setTimeout(() => { busy[k] = false; }, 20000);
    const cb = (d) => { busy[k] = false; done(d); };
    cb.onErr = (msg) => { busy[k] = false; if (['tabs', 'bm', 'dl'].includes(k)) done({ error: msg }); }; // background looks fail quietly
    dispCall(op, cb);
  };
  // last time's browser list: the page draws at once instead of waiting for the PC (replaced when the PC answers)
  if (!Z.webBrowsers) Z.webBrowsers = LS.get('webBrowsers', null);
  every('brw', 5000, { op: 'webbrowsers' }, (d) => {
    const c = !same(d, Z.webBrowsers); Z.webBrowsers = d;
    if (c) try { LS.set('webBrowsers', d); } catch { /* storage full: not kept */ }
    webDraw(c);
  });
  every('tab', 3000, { op: 'webtab' }, (d) => { const c = !same(d, Z.webTab); Z.webTab = d; webDraw(c); });
  const list = Z.webBrowsers; if (!list) return;
  const B = list.find((b) => b.id === LS.get('webB', '')) || list.find((b) => b.on) || list[0]; if (!B) return;
  const P = LS.get('webP:' + B.id, '') || B.profiles[0]?.dir;
  // each browser has its own sites: last time's list shows at once, then one fresh look per app start
  const SS = Z.webSitesBy || (Z.webSitesBy = {}); if (!SS[B.id]) SS[B.id] = LS.get('webSites:' + B.id, null); Z.webSites = SS[B.id];
  const fresh = Z.webSitesFresh || (Z.webSitesFresh = {});
  if (!fresh[B.id]) every('sites:' + B.id, 60000, { op: 'websites', b: B.id, p: P }, (d) => { fresh[B.id] = true; const c = !same(d, SS[B.id]); sitesKeep(B.id, d); webDraw(c); });
  const D = Z.webData || (Z.webData = {}); const sel = B.id + '|' + P;
  const put = (k) => (d) => { if (sel !== (Z.webSel || sel)) return; const c = !same(d, D[k]); D[k] = d; webDraw(c); };
  if (Z.webSel !== sel) { Z.webSel = sel; for (const k of Object.keys(D)) delete D[k]; }
  const seg = Z.web?.seg || 'tabs';
  if (B.on && seg === 'tabs') every('tabs', 4000, { op: 'webtabs', b: B.id, p: P }, put('tabs'));
  if (B.on && seg === 'bm') every('bm', 60000, { op: 'webbm', b: B.id, p: P }, put('bm'));
  every('dl', seg === 'dl' ? 2000 : 6000, { op: 'webdl', b: B.id, p: P }, (d) => {
    // download speed from the change since the last look (smoothed)
    const sp = Z.dlSpeed || (Z.dlSpeed = {}); const prev = Z.dlPrev || {}; const t = Date.now();
    for (const x of Array.isArray(d) ? d : []) if (x.state === 0 && prev[x.id]) {
      const v = Math.max(0, (x.recv - prev[x.id].recv) / ((t - prev[x.id].t) / 1000)); sp[x.id] = sp[x.id] ? sp[x.id] * 0.5 + v * 0.5 : v;
    }
    Z.dlPrev = Object.fromEntries((Array.isArray(d) ? d : []).map((x) => [x.id, { recv: x.recv, t }]));
    put('dl')(d);
  });
}
function webTabNow() {
  if (Z.webAt) Z.webAt.tab = 0;
  dispCall({ op: 'webtab' }, (d) => { const c = !same(d, Z.webTab); Z.webTab = d; webDraw(c); });
}
/** A link shared to Phone Deck from another phone app (the Android app keeps it): open it on the PC. */
window.phoneDeckShared = () => {
  const url = window.PhoneDeck?.takeShared?.(); if (!url) return;
  dispCall({ op: 'webopen', url, b: LS.get('webB', '') || undefined }, (d) => toast('opened on the pc · ' + d.url.replace(/^https?:\/\//, '').slice(0, 40)));
};
/** Keep the web page's live parts fresh: servers every 5 s, the browser tab every 3 s, sites once. */

// ------------------------------------------------------------------ sys
/** Slow-changing PC details for the backs of the graph cards. Asked when you flip one, at most every 10 s. */
function sysInfoGet() {
  if (Z.sysInfoBusy || Date.now() - (Z.sysInfoAt || 0) < 60000) return;
  Z.sysInfoBusy = true;
  dispCall({ op: 'sysinfo' }, (d) => { Z.sysInfo = d; Z.sysInfoAt = Date.now(); Z.sysInfoBusy = false; if (Z.zone === 'sys' && !Z.sysTouch) renderZone(); });
  setTimeout(() => { Z.sysInfoBusy = false; }, 45000);
}
const fmtBytes = (b) => (b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b < 1024 ? b + ' B' : Math.round(b / 1024) + ' KB');
const gb = (b) => (b >= 1099511627776 ? (b / 1099511627776).toFixed(1) + ' TB' : (b / 1073741824).toFixed(b >= 107374182400 ? 0 : 1) + ' GB');
/** The back of one graph card: a few label / value lines, plus a bar where it helps. */
function sysBack(name, s, color) {
  const I = Z.sysInfo; const box = div('gdet');
  const row = (k, v) => { if (v == null || v === '') return; const r = div('gd'); r.append(span('gk', k), span('gv', String(v))); box.append(r); };
  const bar = (label, used, total, sub) => {
    const r = div('gbar'); const top = div('gd'); top.append(span('gk', label), span('gv', sub)); const b = div('gb'); const f = div(); f.style.width = Math.min(100, used / total * 100) + '%'; f.style.background = color; b.append(f); r.append(top, b); box.append(r);
  };
  const top = (s?.top || []);
  if (name === 'cpu') {
    row('chip', I?.cpu?.name?.replace(/\(R\)|\(TM\)|CPU|Processor/g, '').replace(/\s+/g, ' ').trim());
    if (I?.cpu) row('cores', `${I.cpu.cores} cores · ${I.cpu.threads} threads`);
    if (I?.cpu?.now) row('speed', `${(I.cpu.now / 1000).toFixed(2)} GHz (base ${(I.cpu.mhz / 1000).toFixed(1)})`);
    row('programs', I?.procs && `${I.procs} running`);
    row('busiest', top.slice(0, 3).map((p) => `${p.name} ${p.cpu.toFixed(1)}%`).join(' · '));
  } else if (name === 'ram') {
    if (s) bar('in use', s.ram, s.ramTotal, `${s.ram.toFixed(1)} of ${Math.round(s.ramTotal)} GB`);
    if (I?.ram) row('free', gb(I.ram.free));
    if (I?.ram) row('committed', `${gb(I.ram.commit)} of ${gb(I.ram.commitMax)}`);
    row('biggest', [...top].sort((a, b) => b.mb - a.mb).slice(0, 3).map((p) => `${p.name} ${p.mb >= 1024 ? (p.mb / 1024).toFixed(1) + 'G' : p.mb + 'M'}`).join(' · '));
  } else if (name === 'gpu') {
    const gp = s?.gpu; const x = I?.gpu;
    row('card', gp?.name);
    if (gp) bar('video memory', gp.mem, gp.memTotal, `${(gp.mem / 1024).toFixed(1)} of ${Math.round(gp.memTotal / 1024)} GB`);
    if (gp) row('temperature', `${Math.round(gp.temp)}°C`);
    if (x) row('clock', `${x.mhz} of ${x.mhzMax} MHz`);
    if (x) row('power', `${x.watts.toFixed(1)} W · ${x.state === 'P8' ? 'resting' : x.state === 'P0' ? 'full power' : x.state}`);
    if (x) row('driver', x.driver);
  } else if (name === 'network') {
    const n = I?.net;
    row('adapter', n && (n.ssid ? `${n.name} · ${n.ssid}` : n.name));
    if (n?.signal) row('signal', `${n.signal.trim()} · ${n.band || ''}`);
    row('link speed', n?.speed);
    row('pc address', n?.ip);
    const tot = Z.stats.reduce((a, x) => [a[0] + (x.rx || 0), a[1] + (x.tx || 0)], [0, 0]);
    row('last minute', `${fmtBytes(tot[0])} ↓ · ${fmtBytes(tot[1])} ↑`);
  } else if (name === 'disk') {
    for (const d of I?.drives || []) bar(`${d.name} ${d.label || ''}`.trim(), d.total - d.free, d.total, `${gb(d.free).replace(' GB', '')} / ${gb(d.total)} free`);
    if (s?.disk >= 0) row('busy', Math.round(s.disk) + '%');
  } else if (name === 'battery') {
    const b = I?.bat;
    row('status', s ? (s.ac ? (s.bat >= 100 ? 'plugged in · full' : 'plugged in · charging') : 'on battery') : '');
    if (b?.rate) row('charging at', (b.rate / 1000).toFixed(1) + ' W');
    if (b?.drain) row('using', (b.drain / 1000).toFixed(1) + ' W');
    if (s && !s.ac && s.batLeft > 0) row('time left', `${Math.floor(s.batLeft / 3600)}h ${Math.round(s.batLeft % 3600 / 60)}m`);
    if (b?.full) row('capacity', (b.full / 1000).toFixed(1) + ' Wh' + (b.design ? ` · ${Math.round(b.full / b.design * 100)}% health` : ''));
    row('power plan', I?.plan);
    if (s?.up) row('pc on for', `${Math.floor(s.up / 86400)}d ${Math.floor(s.up % 86400 / 3600)}h ${Math.floor(s.up % 3600 / 60)}m`);
  } else if (name === 'disk busy') { row('busy', s?.disk >= 0 ? Math.round(s.disk) + '%' : '—'); }
  if (!I) { // still reading: shimmering placeholder lines, then the real ones fade in
    for (const w of [70, 55, 80, 45]) { const r = div('gd skel-row'); const a = div('skel'); a.style.width = '30%'; const b = div('skel'); b.style.width = w * 0.6 + '%'; r.append(a, b); box.append(r); }
    box.append(div('dim small skel-note', 'reading from the pc…'));
  } else if (!Z.sysInfoShown) { box.classList.add('fadein'); Z.sysInfoShown = true; }
  return box;
}
function zSys(stage, ctx) {
  const st = Z.stats;
  const s = st[st.length - 1];
  sysInfoGet(); // fetch the card details early, so flipping a card shows them right away
  const grid = div('graphs six');
  // the page redraws every second: keep where you scrolled, and don't redraw while your finger is on it
  requestAnimationFrame(() => { grid.scrollTop = Z.sysScroll || 0; });
  grid.addEventListener('scroll', () => { Z.sysScroll = grid.scrollTop; }, { passive: true });
  grid.addEventListener('touchstart', () => { Z.sysTouch = true; }, { passive: true });
  grid.addEventListener('touchend', () => { setTimeout(() => { Z.sysTouch = false; }, 600); }, { passive: true });
  // one card: big number, and one or two lines over the last 60 seconds (second line is thinner, with its own colour)
  Z.flip = Z.flip || new Set();
  const g = (name, val, unit, key, color, max, key2, color2, legend) => {
    // a card with two faces: the graph, and (tap to flip) more details about it
    const outer = div('gflip' + (Z.flip.has(name) ? ' flipped' : ''));
    const inner = div('gflip-in');
    const c = card('graph gface');
    const back = card('graph gface gback');
    back.append(head(name, 'details'), sysBack(name, s, color));
    inner.append(c, back); outer.append(inner);
    outer.onclick = () => {
      vibrate(8);
      // one card at a time: flipping this one turns any other back to its graph
      const was = Z.flip.has(name); Z.flip.clear();
      grid.querySelectorAll('.gflip.flipped').forEach((x) => { if (x !== outer) x.classList.remove('flipped'); });
      if (!was) { Z.flip.add(name); sysInfoGet(); }
      outer.classList.toggle('flipped', !was);
    };
    c.append(head(name, legend || '60s'));
    const v = div('gval'); v.style.color = color;
    const num = span('', val);
    const n = parseFloat(val); const dec = (val.split('.')[1] || '').length;
    if (!Number.isNaN(n)) tween('sys-' + name, n, (x) => { num.textContent = x.toFixed(dec); });
    v.append(num, span('unit', ' ' + unit));
    const a1 = st.map(key); const a2 = key2 ? st.map(key2) : null;
    const top = max ?? Math.max(1, ...a1, ...(a2 || []));
    const sv = spark(a1, 300, 60, color, true, top);
    if (a2) { const l2 = spark(a2, 300, 60, color2, false, top).querySelector('polyline'); if (l2) { l2.setAttribute('stroke-dasharray', '3 2'); sv.append(l2); } }
    c.append(v, st.length > 1 ? sv : div('skel skel-graph'));
    grid.append(outer);
  };
  const leg = (a, ca, b2, cb) => { const h = span('glegend'); const x = span('', a); x.style.color = ca; const y = span('', b2); y.style.color = cb; h.append(x, ' ', y); return h; };
  const rate = (n) => fmtRate(Math.max(0, n || 0)).split(' ');
  g('cpu', s ? String(Math.round(s.cpu)) : '…', '%', (x) => x.cpu, '#4ADE80', 100);
  g('ram', s ? s.ram.toFixed(1) : '…', s ? `/ ${Math.round(s.ramTotal)} GB` : 'GB', (x) => x.ram, '#67E8F9', s?.ramTotal);
  g('gpu', s?.gpu ? String(s.gpu.use) : '—', s?.gpu ? `% · ${Math.round(s.gpu.temp)}°C` : '', (x) => x.gpu?.use ?? 0, '#FB923C', 100, (x) => x.gpu?.temp ?? 0, '#F87171', leg('use', '#FB923C', '°C', '#F87171'));
  const nr = rate(s?.rx); const nt = rate(s?.tx);
  g('network', s ? nr[0] : '…', s ? `${nr[1]} ↓` : '', (x) => x.rx, '#C084FC', null, (x) => x.tx, '#F0ABFC', leg('', '#C084FC', s ? `↑ ${nt.join(' ')}` : '↑', '#F0ABFC'));
  const dr = rate(s?.drd); const dw = rate(s?.dwr);
  g('disk', s && s.drd >= 0 ? dr[0] : '—', s && s.drd >= 0 ? `${dr[1]} read` : '', (x) => Math.max(0, x.drd), '#FACC15', null, (x) => Math.max(0, x.dwr), '#FDE68A', leg('', '#FACC15', s && s.dwr >= 0 ? `write ${dw.join(' ')}` : 'write', '#FDE68A'));
  if (s?.bat != null) g('battery', String(s.bat), s.ac ? '% · plugged in' : '% · on battery', (x) => x.bat ?? 0, s.bat <= 20 && !s.ac ? '#F87171' : '#4ADE80', 100);
  else g('disk busy', s && s.disk >= 0 ? String(Math.round(s.disk)) : '—', '%', (x) => Math.max(0, x.disk), '#FACC15', 100);
  stage.append(grid);

  // the PC's other vitals, in the right panel
  const pc = div('vitals');
  const vit = (label, value, sub, color) => { const c = div('vital'); const v = div('vval', value); if (color) v.style.color = color; c.append(span('vlab', label), v, div('dim small', sub || '')); pc.append(c); };
  const gp = s?.gpu;
  if (gp) vit('gpu', gp.use + '%', `${Math.round(gp.temp)}°C`, gp.temp >= 85 ? '#F87171' : '#FB923C');
  if (s?.bat != null) vit('battery', s.bat + '%', s.ac ? (s.bat >= 100 ? '' : '⚡ charging') : s.batLeft > 0 ? `${Math.floor(s.batLeft / 3600)}h ${Math.round(s.batLeft % 3600 / 60)}m` : 'battery', s.ac ? '#4ADE80' : s.bat <= 20 ? '#F87171' : '#FACC15');
  if (s?.up) vit('uptime', s.up >= 86400 ? `${Math.floor(s.up / 86400)}d ${Math.floor(s.up % 86400 / 3600)}h` : `${Math.floor(s.up / 3600)}h ${Math.floor(s.up % 3600 / 60)}m`, '');
  ctx.append(head('pc'), pc);

  const tm = el('button', 'nlink', 'task mgr ↗');
  tm.onclick = () => { vibrate(8); send({ t: 'pad', op: 'key', key: 'ctrl+shift+esc' }); toast('task manager opened on the pc'); };
  ctx.append(head('top programs', 'cpu · mem'));
  const top = div('top');
  const hi = Math.max(10, ...(s?.top || []).map((p) => p.cpu));
  for (const p of (s?.top || []).slice(0, 10)) {
    const r = div('trow');
    const bar = div('tbar'); const fill = div(); fill.style.width = (p.cpu / hi * 100) + '%'; bar.append(fill);
    r.append(span('tname', p.name), span('dim tnum', p.cpu.toFixed(1) + '%'), span('dim tnum tmb', p.mb >= 1024 ? (p.mb / 1024).toFixed(1) + ' GB' : (p.mb || 0) + ' MB'));
    // hold a program to end it (asks first)
    holdTap(r, () => {}, () => appSheet(`end ${p.name}?`, (sh, close) => {
      sh.append(div('dim small', 'closes every window of it right away. unsaved work in it is lost.'));
      const b = el('button', 'wclose', `end ${p.name}`);
      b.onclick = () => { vibrate(20); close(); dispCall({ op: 'kill', name: p.name }, (d) => toast(d.message)); };
      sh.append(b);
    }));
    top.append(r);
  }
  if (!s) top.append(div('dim small', s ? '' : 'waiting for the pc…'));
  const foot = div('zrow tfoot'); foot.append(span('dim small', 'hold to end'), tm);
  ctx.append(top, foot);
}

// ------------------------------------------------------------------ focus: meeting helpers + focus timer
// The PC does the work (src/focus.js): who's using the mic/camera, real mic mute, meeting keys, and the timer.
function focusLoad(force) {
  if ((Z.focusBusy && Date.now() - Z.focusAt < 8000) || (!force && Date.now() - (Z.focusAt || 0) < 1800)) return; // a reply lost when the pc restarted: ask again after 8 s
  Z.focusBusy = true; Z.focusAt = Date.now();
  const cb = (d) => {
    Z.focusBusy = false; d.skew = Date.now() - d.now; // phone clock vs PC clock
    const was = JSON.stringify({ ...Z.focus, now: 0, skew: 0 }); Z.focus = d;
    if (zonesActive() && Z.zone === 'focus' && !Z.typing && was !== JSON.stringify({ ...d, now: 0, skew: 0 })) renderZone();
  };
  cb.onErr = (m) => { Z.focusBusy = false; Z.focus = Z.focus || { err: m }; };
  dispCall({ op: 'focusstate' }, cb);
}
setInterval(() => { if (zonesActive() && Z.zone === 'focus' && !document.hidden) focusLoad(); }, 2000);
/** The countdown ticks here, between PC updates, without redrawing the page. */
setInterval(() => { if (Z.zone === 'focus' && zonesActive()) focusTick(); }, 1000);
const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); const h = Math.floor(s / 3600); const m = Math.floor(s % 3600 / 60); return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };
function focusTick() {
  const F = Z.focus; const now = Date.now() - (F?.skew || 0);
  for (const r of document.querySelectorAll('.fring[data-end]')) {
    const end = +r.dataset.end; const start = +r.dataset.start; const left = end - now;
    r.querySelector('.fr-time').textContent = mmss(left);
    const arc = r.querySelector('.fr-arc'); const len = +arc.dataset.len;
    arc.style.strokeDashoffset = String(len * (1 - Math.max(0, Math.min(1, left / (end - start)))));
    if (left <= 0 && !Z.focusEnding) { Z.focusEnding = true; setTimeout(() => { Z.focusEnding = false; focusLoad(true); }, 1500); }
  }
  for (const t of document.querySelectorAll('.mlive-t[data-since]')) t.textContent = mmss(now - +t.dataset.since).replace(/^(\d+:\d\d):\d\d$/, (x) => x);
}
function focusDo(msg, ok) { const cb = (d) => { if (d?.mic) { d.skew = Date.now() - d.now; Z.focus = d; renderZone(); } ok?.(d); }; dispCall(msg, cb); }

function zFocus(stage, ctx) {
  const F = Z.focus; focusLoad();
  const tab = LS.get('focusTab', 'meeting');
  const seg = div('wseg fseg');
  for (const [id, label, icon] of [['meeting', 'meeting', 'video'], ['focus', 'focus', 'moon']]) {
    const b = el('button', 'wsegb' + (tab === id ? ' on' : '')); b.append(iconSvg(icon, 14), span('', label));
    b.onclick = () => { vibrate(6); LS.set('focusTab', id); renderZone(); }; seg.append(b);
  }
  stage.append(seg);
  if (!F) { const sk = div('fpage'); sk.append(div('skel', ''), div('skel', '')); stage.append(sk); return; }
  if (F.err && !F.mic) { stage.append(div('fempty', F.err)); return; }
  if (tab === 'meeting') meetPage(stage, ctx, F); else focusPage(stage, ctx, F);
}

function meetPage(stage, ctx, F) {
  const page = div('fpage meet');
  // who is live: anything using the mic or camera right now
  const users = [...F.mic.map((x) => ({ ...x, what: 'mic' })), ...F.cam.map((x) => ({ ...x, what: 'camera' }))];
  const live = div('mlive' + (users.length ? ' on' : ''));
  if (users.length) {
    const since = Math.min(...users.map((u) => u.since));
    const names = [...new Set(users.map((u) => u.name))].join(', ');
    const what = [F.mic.length && 'mic', F.cam.length && 'camera'].filter(Boolean).join(' + ');
    live.append(span('mlive-dot', ''), span('mlive-l', 'live'), span('mlive-n', `${names} · ${what}`), span('mlive-t', ''));
    live.lastChild.dataset.since = since; live.lastChild.textContent = mmss(Date.now() - F.skew - since);
  } else live.append(span('mlive-dot', ''), span('mlive-n', 'no one is using the mic or camera'));
  page.append(live);

  const main = div('mmain');
  // the real microphone switch: mutes the PC's mic for every app
  const mic = el('button', 'mmic' + (F.muted ? ' muted' : ''));
  mic.append(iconSvg(F.muted ? 'micoff' : 'mic', 46), span('mmic-l', F.muted ? 'muted' : 'mic on'), span('mmic-s', 'for every app'));
  mic.onclick = () => { vibrate(F.muted ? 10 : [20, 40, 20]); mic.classList.toggle('muted'); focusDo({ op: 'focusmic', muted: !F.muted }, (d) => toast(d.muted ? 'mic muted on the pc' : 'mic is on')); setTimeout(() => focusLoad(true), 300); };
  main.append(mic);

  const keys = div('mkeys'); const app = F.app;
  const k = (id, icon, label, cls = '') => {
    const ok = app?.keys.includes(id);
    const b = el('button', 'mkey ' + cls + (ok ? '' : ' off')); b.append(iconSvg(icon, 26), span('', label));
    b.onclick = () => {
      if (!app) return toast('open Teams, Zoom or Meet on the pc first', true);
      if (!ok) return toast(`${app.name} has no shortcut for that`, true);
      vibrate(10); b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 300);
      focusDo({ op: 'focuskey', key: id }, (d) => toast(`${label} · ${d.app}`));
    };
    keys.append(b);
  };
  k('cam', 'video', 'camera'); k('hand', 'hand', 'raise hand'); k('share', 'share', 'share screen'); k('leave', 'hangup', 'leave', 'red');
  main.append(keys);
  page.append(main);
  page.append(div('mnote', app ? `keys go to ${app.name} on the pc` : 'keys work when Teams, Zoom or Google Meet is open on the pc'));
  stage.append(page);

  focusSide(ctx, F);
  ctx.append(head('using them now'));
  const list = div('mused');
  if (!users.length) list.append(div('dim small', 'nothing — mic and camera are free'));
  for (const u of users) { const r = div('mu'); r.append(iconSvg(u.what === 'mic' ? 'mic' : 'video', 14), span('mu-n', u.name), span('dim small', 'since ' + hhmm(new Date(u.since)))); list.append(r); }
  ctx.append(list);
}

/** Quiet + awake switches, shared by both tabs. */
function focusSide(ctx, F) {
  ctx.append(head('quick switches'));
  const g = div('fsw');
  for (const [op, icon, label] of [['dnd', 'moon', 'do not disturb'], ['awake', 'zap', 'keep pc awake']]) {
    const on = F.disp[op]; const b = el('button', 'fswb' + (on ? ' on' : ''));
    b.append(iconSvg(icon, 16), span('', label), span('fsw-t', ''));
    b.onclick = () => { vibrate(8); b.classList.toggle('on'); dispCall({ op, on: !on }, () => focusLoad(true)); };
    g.append(b);
  }
  ctx.append(g);
}

function focusPage(stage, ctx, F) {
  const page = div('fpage ftimer');
  const R = F.run; const now = Date.now() - F.skew;
  // the ring
  const size = 230; const rad = 100; const len = 2 * Math.PI * rad;
  const ring = div('fring' + (R ? ' ' + R.kind : ''));
  const ns = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  for (const cls of ['fr-bg', 'fr-arc']) { const c = document.createElementNS(ns, 'circle'); c.setAttribute('cx', size / 2); c.setAttribute('cy', size / 2); c.setAttribute('r', rad); c.setAttribute('class', cls); svg.append(c); }
  const arc = svg.lastChild; arc.dataset.len = len; arc.style.strokeDasharray = len;
  const mid = div('fr-mid');
  if (R) {
    ring.dataset.start = R.start; ring.dataset.end = R.end;
    arc.style.strokeDashoffset = String(len * (1 - Math.max(0, (R.end - now) / (R.end - R.start))));
    mid.append(div('fr-k', R.kind === 'break' ? 'break' : 'focus'), div('fr-time', mmss(R.end - now)), div('fr-u', 'until ' + hhmm(new Date(R.end + F.skew))));
  } else {
    arc.style.strokeDashoffset = String(len);
    const pick = LS.get('focusMins', 25);
    mid.append(div('fr-k', 'ready'), div('fr-time', pick + ':00'), div('fr-u', 'minutes of focus'));
  }
  ring.append(svg, mid); page.append(ring);

  const side = div('fctl');
  const last = F.last; const recent = last && Date.now() - F.skew - last.at < 15 * 60000;
  if (R) {
    side.append(div('fctl-t', R.kind === 'break' ? 'take it easy ☕' : 'deep work'),
      div('dim small', R.kind === 'break' ? 'back to it when the ring is empty' : 'notifications are held · the pc stays awake'));
    const row = div('fctl-b');
    const more = el('button', 'fbtn'); more.append(iconSvg('plus', 16), span('', '5 min')); more.onclick = () => { vibrate(8); focusDo({ op: 'focusmore' }); };
    const stop = el('button', 'fbtn red'); stop.append(iconSvg('stop', 16), span('', R.kind === 'break' ? 'end break' : 'stop')); stop.onclick = () => { vibrate(15); focusDo({ op: 'focusstop' }, () => toast(R.kind === 'break' ? 'break over' : 'focus stopped')); };
    row.append(more, stop); side.append(row);
  } else if (recent && last.kind === 'focus' && last.complete) {
    side.append(div('fctl-t', `nice — ${last.mins} min done 🎉`), div('dim small', 'a short break helps the next round'));
    const row = div('fctl-b');
    for (const m of [5, 15]) { const b = el('button', 'fbtn main'); b.append(iconSvg('coffee', 16), span('', `${m} min break`)); b.onclick = () => { vibrate(10); focusDo({ op: 'focusstart', kind: 'break', mins: m }); }; row.append(b); }
    const skip = el('button', 'fbtn'); skip.append(iconSvg('play', 16), span('', 'next round')); skip.onclick = () => { vibrate(10); focusDo({ op: 'focusstart', kind: 'focus', mins: LS.get('focusMins', 25), dnd: LS.get('focusDnd', true), awake: LS.get('focusAwake', true) }); };
    row.append(skip); side.append(row);
  } else {
    side.append(div('fctl-t', 'how long?'));
    const chips = div('fchips'); const pick = LS.get('focusMins', 25);
    for (const m of [25, 50, 90]) { const c = el('button', 'fchip' + (pick === m ? ' on' : ''), m + ' min'); c.onclick = () => { vibrate(6); LS.set('focusMins', m); renderZone(); }; chips.append(c); }
    const own = el('button', 'fchip' + ([25, 50, 90].includes(pick) ? '' : ' on'), [25, 50, 90].includes(pick) ? 'other…' : pick + ' min');
    own.onclick = () => appSheet('minutes of focus', (sh, close) => {
      const row = nameInput(String(pick), (v) => { const n = Math.round(+v); if (n >= 1 && n <= 240) { LS.set('focusMins', n); close(); renderZone(); } else toast('1 to 240 minutes', true); });
      const i = row.querySelector('input'); i.type = 'number'; i.inputMode = 'numeric'; i.placeholder = 'minutes'; row.querySelector('button').textContent = 'set'; sh.append(row);
    });
    chips.append(own); side.append(chips);
    const opts = div('fchips');
    for (const [key, label] of [['focusDnd', 'hold notifications'], ['focusAwake', 'keep pc awake']]) {
      const on = LS.get(key, true); const c = el('button', 'fopt' + (on ? ' on' : '')); c.append(span('fopt-box', on ? '✓' : ''), span('', label));
      c.onclick = () => { vibrate(6); LS.set(key, !on); renderZone(); }; opts.append(c);
    }
    side.append(opts);
    const go = el('button', 'fbtn main big'); go.append(iconSvg('play', 18), span('', 'start focus'));
    go.onclick = () => { vibrate([15, 30, 15]); focusDo({ op: 'focusstart', kind: 'focus', mins: pick, dnd: LS.get('focusDnd', true), awake: LS.get('focusAwake', true) }, () => toast(`focus for ${pick} min · see you at ${hhmm(new Date(Date.now() + pick * 60000))}`)); };
    side.append(go);
  }
  page.append(side); stage.append(page);

  // today and the last 7 days
  ctx.append(head('today'));
  const t = div('ftoday');
  const h = Math.floor(F.today.mins / 60); const mi = F.today.mins % 60;
  t.append(div('ft-big', h ? `${h}h ${mi}m` : `${mi} min`), div('dim small', `${F.today.rounds} round${F.today.rounds === 1 ? '' : 's'} finished`));
  ctx.append(t, head('last 7 days'));
  const wk = div('fweek'); const top = Math.max(30, ...F.week.map((d) => d.mins));
  for (const d of F.week) {
    const col = div('fw-c'); const bar = div('fw-b'); bar.style.height = Math.max(2, d.mins / top * 100) + '%';
    if (d.mins) bar.title = d.mins + ' min';
    col.append(div('fw-v', d.mins ? String(d.mins) : ''), bar, div('fw-d', 'SMTWTFS'[new Date(d.day + 'T12:00').getDay()]));
    wk.append(col);
  }
  ctx.append(wk);
  focusSide(ctx, F);
}

// ------------------------------------------------------------------ power: sleep, restart, timers, battery
// Power is the second tab of the quick page.
const onTab = (t) => Z.zone === 'quick' && LS.get('qTab', 'settings') === t;
// The PC side is src/power.js. Every action that ends your session asks first.
function powerLoad(force) {
  if ((Z.powerBusy && Date.now() - Z.powerAt < 8000) || (!force && Date.now() - (Z.powerAt || 0) < 5000)) return;
  Z.powerBusy = true; Z.powerAt = Date.now();
  const cb = (d) => {
    Z.powerBusy = false; d.skew = Date.now() - d.now;
    const was = JSON.stringify({ ...Z.power, now: 0, skew: 0 }); Z.power = d;
    if (zonesActive() && onTab('power') && !document.querySelector('.afold-bg') && was !== JSON.stringify({ ...d, now: 0, skew: 0 })) renderZone();
  };
  cb.onErr = (m) => { Z.powerBusy = false; Z.power = Z.power || { err: m }; if (onTab('power')) renderZone(); };
  dispCall({ op: 'powerstate' }, cb);
}
setInterval(() => { if (zonesActive() && onTab('power') && !document.hidden) powerLoad(); }, 5000);
setInterval(() => { // the timer's countdown, between PC updates
  for (const x of document.querySelectorAll('.ptimer-left[data-at]')) x.textContent = mmss(+x.dataset.at - (Date.now() - (Z.power?.skew || 0)));
}, 1000);

const POWER = {
  lock: { icon: 'lock', label: 'lock', title: 'Lock the PC?', note: 'You can sign back in with your PIN or password.', quick: true },
  sleep: { icon: 'moon', label: 'sleep', title: 'Put the PC to sleep?', note: 'The phone loses its connection until the PC wakes up.', verb: 'going to sleep' },
  hibernate: { icon: 'snow', label: 'hibernate', title: 'Hibernate the PC?', note: 'Saves everything to disk and powers off. Opening it brings you back where you were. The phone loses its connection.', verb: 'hibernating' },
  signout: { icon: 'logout', label: 'sign out', title: 'Sign out of Windows?', note: 'Open apps close. Unsaved work may be lost.', verb: 'signing out', count: true },
  restart: { icon: 'refresh', label: 'restart', title: 'Restart the PC?', note: 'Open apps close. Unsaved work may be lost.', verb: 'restarting', count: true, cls: 'amber' },
  shutdown: { icon: 'power', label: 'shut down', title: 'Shut down the PC?', note: 'Open apps close and the PC turns off. You can\'t turn it back on from the phone.', verb: 'shutting down', count: true, cls: 'red' },
};

/** "Restart the PC?" box. Restart, shut down and sign out then count down 10 s, so you can still cancel. */
function powerConfirm(what) {
  const P = POWER[what];
  appSheet('', (sh, close) => {
    sh.classList.add('fconf', 'pconf', P.cls || ''); sh.querySelector('.alabel')?.remove();
    const ic = div('fconf-i'); ic.append(iconSvg(P.icon, 26));
    sh.append(ic, div('fconf-t', P.title), div('fconf-m', P.note));
    const row = div('fconf-b');
    const no = el('button', 'fconf-no', 'cancel');
    const yes = el('button', 'fconf-yes'); yes.append(iconSvg(P.icon, 15), span('', P.label));
    let tick = null;
    no.onclick = () => { clearInterval(tick); close(); if (tick) toast('cancelled — nothing happened'); };
    const go = () => { close(); dispCall({ op: 'powerdo', what }, () => toast(`pc ${P.verb}…`)); };
    yes.onclick = () => {
      vibrate(20);
      if (!P.count) return go();
      // last chance: 10 seconds on the phone before anything is sent
      let n = 10; yes.disabled = true; yes.classList.add('counting'); no.textContent = 'stop — don\'t do it';
      const show = () => { yes.lastChild.textContent = `${P.verb} in ${n}`; };
      show(); tick = setInterval(() => { n--; if (n <= 0) { clearInterval(tick); go(); } else { vibrate(5); show(); } }, 1000);
    };
    row.append(no, yes); sh.append(row);
  });
}

function zPower(stage, ctx) {
  const D = Z.power; powerLoad();
  if (!D) { const sk = div('ppage'); sk.append(div('skel', ''), div('skel', '')); stage.append(sk); return; }
  if (D.err && !('bat' in D)) { stage.append(div('fempty', D.err)); return; }
  const page = div('ppage');

  // top: battery + power mode
  const top = div('ptop');
  const bat = div('pbat'); const b = D.bat;
  if (b) {
    const low = b.pct <= 20 && !b.ac;
    const lvl = div('pbat-lvl' + (low ? ' low' : b.ac ? ' ac' : '')); const fill = div('pbat-fill'); fill.style.width = b.pct + '%'; lvl.append(fill, span('pbat-cap', ''));
    const txt = div('pbat-t');
    txt.append(div('pbat-pct', b.pct + '%'), div('pbat-s', b.ac ? (b.pct >= 100 ? 'full · plugged in' : '⚡ charging') : b.left ? `${Math.floor(b.left / 60)}h ${b.left % 60}m left` : 'on battery'));
    if (D.health) txt.append(div('pbat-h', `health ${D.health.pct}%${D.health.cycles ? ` · ${D.health.cycles} cycles` : ''}`));
    const row = div('pbat-row'); row.append(lvl, txt); bat.append(row);
    if (D.hist?.length > 1) { const sv = spark(D.hist.map((h) => h[1]), 300, 44, low ? '#F87171' : '#4ADE80', true, 100); sv.classList.add('pbat-chart'); bat.append(sv, div('pbat-cl', 'last 24 hours')); }
  } else bat.append(div('dim small', 'no battery — this pc runs on mains power'));
  top.append(bat);

  const mode = div('pmode'); mode.append(div('ptitle', 'power mode'));
  const ms = div('pmode-s');
  for (const [id, label, icon] of [['saver', 'best battery', 'battery'], ['balanced', 'balanced', 'sliders'], ['best', 'best performance', 'rocket']]) {
    const x = el('button', 'pm' + (D.mode === id ? ' on' : '')); x.append(iconSvg(icon, 18), span('', label));
    x.onclick = () => { if (D.mode === id) return; vibrate(8); ms.querySelectorAll('.pm').forEach((y) => y.classList.toggle('on', y === x)); dispCall({ op: 'powermode', mode: id }, (d) => { d.skew = Date.now() - d.now; Z.power = d; toast(label + ' mode'); renderZone(); }); };
    ms.append(x);
  }
  mode.append(ms); top.append(mode); page.append(top);

  // the big buttons
  const grid = div('pacts');
  for (const what of ['lock', 'sleep', 'hibernate', 'signout', 'restart', 'shutdown']) {
    if (what === 'hibernate' && !D.hibernate) continue;
    const P = POWER[what]; const x = el('button', 'pact ' + (P.cls || '')); x.append(iconSvg(P.icon, 26), span('', P.label));
    x.onclick = () => { vibrate(8); if (P.quick) dispCall({ op: 'powerdo', what }, () => toast('pc locked')); else powerConfirm(what); };
    grid.append(x);
  }
  page.append(grid);

  // timer: "shut down in 1 hour"
  const tm = div('ptimer');
  if (D.timer) {
    const P = POWER[D.timer.what];
    tm.classList.add('on'); tm.append(iconSvg('timer', 18), span('ptimer-t', `${P.label} at ${hhmm(new Date(D.timer.at + D.skew))}`));
    const left = span('ptimer-left', mmss(D.timer.at - (Date.now() - D.skew))); left.dataset.at = D.timer.at; tm.append(left);
    const c = el('button', 'fbtn red', 'cancel'); c.onclick = () => { vibrate(10); dispCall({ op: 'powercancel' }, (d) => { d.skew = Date.now() - d.now; Z.power = d; toast('timer cancelled'); renderZone(); }); };
    tm.append(c);
  } else {
    const what = LS.get('pTimerWhat', 'shutdown');
    tm.append(iconSvg('timer', 18));
    const sel = el('button', 'ptimer-w', `${POWER[what].label} ▾`);
    sel.onclick = () => { const order = ['shutdown', 'sleep', 'hibernate', 'restart'].filter((w) => w !== 'hibernate' || D.hibernate); LS.set('pTimerWhat', order[(order.indexOf(what) + 1) % order.length]); renderZone(); };
    tm.append(sel, span('dim small', 'in'));
    for (const [mins, label] of [[15, '15m'], [30, '30m'], [60, '1h'], [120, '2h']]) {
      const c = el('button', 'fchip', label);
      c.onclick = () => { vibrate(10); dispCall({ op: 'powertimer', what, mins }, (d) => { d.skew = Date.now() - d.now; Z.power = d; toast(`${POWER[what].label} in ${label} · cancel any time`); renderZone(); }); };
      tm.append(c);
    }
  }
  page.append(tm);
  stage.append(page);
}

// ------------------------------------------------------------------ quick settings (like Windows' quick settings panel)
// Wi-Fi and Bluetooth show their state; there is no off switch for them on purpose (turning Wi-Fi off cuts the phone off).
function quickLoad(force) {
  if ((Z.quickBusy && Date.now() - Z.quickAt < 10000) || (!force && Date.now() - (Z.quickAt || 0) < 4000)) return;
  Z.quickBusy = true; Z.quickAt = Date.now();
  const cb = (d) => {
    Z.quickBusy = false; const was = JSON.stringify(Z.quick); Z.quick = d;
    if (zonesActive() && onTab('settings') && !Z.drag && !document.querySelector('.afold-bg') && was !== JSON.stringify(d)) renderZone();
  };
  cb.onErr = (m) => { Z.quickBusy = false; Z.quick = Z.quick || { err: m }; if (Z.zone === 'quick') renderZone(); };
  dispCall({ op: 'quickstate' }, cb);
  dispCall({ op: 'state' }, (d) => { if (JSON.stringify(d) !== JSON.stringify(Z.disp)) { Z.disp = d; if (Z.zone === 'quick' && !Z.drag) renderZone(); } });
  if (state.prefs.volume !== false) send({ t: 'volume', op: 'get' }, true);
}
setInterval(() => { if (zonesActive() && onTab('settings') && !document.hidden) quickLoad(); }, 5000);

function zQuick(stage, ctx) {
  const tab = LS.get('qTab', 'settings');
  const tabs = div('wseg fseg qseg');
  for (const [id, label, icon] of [['settings', 'settings', 'sliders'], ['power', 'power', 'power']]) {
    const b = el('button', 'wsegb' + (tab === id ? ' on' : '')); b.append(iconSvg(icon, 14), span('', label));
    b.onclick = () => { vibrate(6); LS.set('qTab', id); renderZone(); }; tabs.append(b);
  }
  stage.append(tabs);
  if (tab === 'power') return zPower(stage, ctx);
  const Q = Z.quick; quickLoad();
  if (!Z.screens?.length) send({ t: 'screens', rid: newRid() }, true);
  const page = div('qpage');
  if (!Q) { page.append(div('skel', ''), div('skel', '')); stage.append(page); return; }

  // Wi-Fi and Bluetooth: what they're doing (no off switch)
  const top = div('qtop');
  const w = Q.wifi; const wc = div('qcard' + (w?.on && w.state === 'connected' ? ' on' : ''));
  const sig = parseInt(w?.signal, 10) || 0;
  const bars = div('qbars'); for (let i = 1; i <= 4; i++) { const b = div('qbar' + (sig >= i * 25 - 10 ? ' lit' : '')); b.style.height = (i * 25) + '%'; bars.append(b); }
  const wh = div('qc-h'); wh.append(iconSvg('wifi', 18), span('qc-n', 'Wi-Fi'), bars);
  wc.append(wh);
  if (!w) wc.append(div('dim small', 'no Wi-Fi on this pc'));
  else if (!w.on) wc.append(div('qc-big', 'off'), div('dim small', 'turn it on at the pc'));
  else if (w.state !== 'connected') wc.append(div('qc-big', 'not connected'));
  else wc.append(div('qc-big', w.ssid || 'connected'), div('qc-sub', [w.signal && `signal ${w.signal}`, w.band, w.speed && `${w.speed} Mbps`].filter(Boolean).join(' · ')));
  top.append(wc);

  const b = Q.bt; const bc = div('qcard' + (b?.on ? ' on' : ''));
  const bh = div('qc-h'); bh.append(iconSvg('switch', 18), span('qc-n', 'Bluetooth'), span('qc-st', b?.on ? 'on' : b ? 'off' : ''));
  bc.append(bh);
  if (!b) bc.append(div('dim small', 'no Bluetooth on this pc'));
  else if (!b.on) {
    const on = el('button', 'fbtn main', 'turn on');
    on.onclick = () => { vibrate(10); on.textContent = 'turning on…'; dispCall({ op: 'quickbton' }, (d) => { Z.quick = { ...Z.quick, ...d }; toast('Bluetooth on'); renderZone(); }); };
    bc.append(on);
  } else {
    const list = div('qbt');
    if (!b.devices) list.append(div('dim small', 'looking for devices…'));
    else if (!b.devices.length) list.append(div('dim small', 'no paired devices'));
    for (const d of (b.devices || []).slice(0, 3)) { const r = div('qbt-d' + (d.on ? ' on' : '')); r.append(span('qbt-dot', ''), span('qbt-n', d.name), span('dim small', d.on ? 'connected' : '')); list.append(r); }
    if ((b.devices || []).length > 3) list.append(div('dim small', `+${b.devices.length - 3} more paired`));
    bc.append(list);
  }
  top.append(bc);
  page.append(top);

  // switches
  const st = Z.disp || {};
  const tiles = div('qtiles');
  const tile = (on, icon, label, sub, fn) => {
    const x = el('button', 'qt' + (on ? ' on' : '')); x.append(iconSvg(icon, 20), span('qt-l', label));
    if (sub) x.append(span('qt-s', sub));
    x.onclick = () => { vibrate(8); x.classList.toggle('on'); fn(!on); }; tiles.append(x);
  };
  const disp = (op, msg) => (v) => dispCall({ op, on: v }, (d) => { Z.disp = d; toast(msg(d[op])); renderZone(); });
  tile(st.night, 'moon', 'night light', '', disp('night', (on) => `night light ${on ? 'on' : 'off'}`));
  tile(st.dark, 'sun', 'dark mode', '', disp('dark', (on) => `dark mode ${on ? 'on' : 'off'}`));
  tile(st.dnd, 'message', 'do not disturb', '', disp('dnd', (on) => (on ? 'do not disturb on' : 'notifications back on')));
  tile(st.awake, 'zap', 'keep awake', '', disp('awake', (on) => (on ? 'pc stays awake' : 'pc can sleep again')));
  tile(st.gray, 'layers', 'grayscale', '', disp('gray', (on) => (on ? 'screens in grayscale' : 'colours back')));
  if (Q.hotspot) tile(Q.hotspot.on, 'wifi', 'hotspot', Q.hotspot.on ? `${Q.hotspot.clients}/${Q.hotspot.max} joined` : '', (v) => { toast(v ? 'starting hotspot…' : 'stopping hotspot…'); dispCall({ op: 'quickhotspot', on: v }, (d) => { Z.quick = { ...Z.quick, ...d }; toast(`hotspot ${d.hotspot?.on ? 'on' : 'off'}`); renderZone(); }); });
  if (st.hdr != null) tile(st.hdr, 'star', 'HDR', 'laptop', disp('hdr', (on) => `laptop hdr ${on ? 'on' : 'off'}`));
  page.append(tiles);

  // volume + laptop brightness (laptop only, never an external screen)
  const sl = div('qsl');
  const v = state.volume;
  const vr = div('qvol'); const vbar = div('dbar'); const vfill = div('dfill'); const vval = span('dval', v ? (v.muted ? 'mute' : v.level + '%') : '…'); vbar.append(vfill);
  if (v) vfill.style.width = (v.muted ? 0 : v.level) + '%';
  const mute = el('button', 'qmute' + (v?.muted ? ' on' : '')); mute.append(iconSvg('volume', 16));
  mute.onclick = () => { vibrate(8); send({ t: 'volume', op: v?.muted ? 'unmute' : 'mute' }); setTimeout(() => quickLoad(true), 400); };
  let vt = null; let von = false;
  const vat = (e) => { const r = vbar.getBoundingClientRect(); return Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 100); };
  const vset = (e) => { const lvl = vat(e); vfill.style.width = lvl + '%'; vval.textContent = lvl + '%'; if (state.volume) { state.volume.level = lvl; state.volume.muted = false; } clearTimeout(vt); vt = setTimeout(() => send({ t: 'volume', op: 'set', level: lvl }), 80); };
  vbar.addEventListener('pointerdown', (e) => { von = true; Z.drag = true; vbar.setPointerCapture(e.pointerId); vset(e); });
  vbar.addEventListener('pointermove', (e) => { if (von) vset(e); });
  for (const ev of ['pointerup', 'pointercancel']) vbar.addEventListener(ev, () => { von = false; Z.drag = false; });
  vr.append(mute, vbar, vval); sl.append(vr);
  const lap = (Z.screens || []).find((m) => m.laptop);
  if (lap) sl.append(briBar(lap));
  page.append(sl);

  // projection (Win+P) and cast (Win+K)
  const pr = div('qproj');
  const topo = st.topo; const other = (Z.screens || []).find((m) => !m.laptop);
  const seg = div('dseg');
  for (const [mode, label, t] of [['laptop', 'laptop only', 1], ['duplicate', 'duplicate', 2], ['extend', 'extend', 4], ['other', (other ? screenName(other) : 'other') + ' only', 8]]) {
    const x = el('button', topo === t ? 'on' : '', label);
    x.onclick = () => {
      if (topo === t) return;
      if ((mode === 'laptop' || mode === 'other') && !x.classList.contains('arm')) { vibrate(8); x.classList.add('arm'); x.textContent = 'sure?'; setTimeout(() => { x.classList.remove('arm'); x.textContent = label; }, 3000); return; }
      vibrate(15); dispCall({ op: 'project', mode }, () => { toast(label + ' · screens are switching'); setTimeout(() => { send({ t: 'screens', rid: newRid() }, true); quickLoad(true); }, 3500); });
    };
    seg.append(x);
  }
  const cast = el('button', 'fbtn'); cast.append(iconSvg('monitor', 16), span('', 'cast'));
  cast.onclick = () => { vibrate(8); send({ t: 'pad', op: 'key', key: 'win+k' }); toast('cast panel opened on the pc'); };
  pr.append(iconSvg('split', 16), seg, cast);
  page.append(pr);
  stage.append(page);
}

// ------------------------------------------------------------------ docker: containers, logs, images, clean-up
// The PC side is src/docker.js (the docker command line). Removing and cleaning up always ask first.
function dockerLoad(force) {
  if ((Z.dockBusy && Date.now() - Z.dockAt < 15000) || (!force && Date.now() - (Z.dockAt || 0) < 3000)) return;
  Z.dockBusy = true; Z.dockAt = Date.now();
  const cb = (d) => {
    Z.dockBusy = false; const was = JSON.stringify(Z.docker); Z.docker = d;
    if (zonesActive() && Z.zone === 'docker' && !Z.drag && !document.querySelector('.afold-bg') && was !== JSON.stringify(d)) renderZone();
  };
  cb.onErr = (m) => { Z.dockBusy = false; Z.docker = Z.docker || { running: false, error: m }; if (Z.zone === 'docker') renderZone(); };
  dispCall({ op: 'dockerstate' }, cb);
}
function dockerImages(force) {
  if (Z.dockImgBusy || (!force && Z.dockImg && Date.now() - Z.dockImg.at < 30000)) return;
  Z.dockImgBusy = true;
  const cb = (d) => { Z.dockImgBusy = false; Z.dockImg = { ...d, at: Date.now() }; if (Z.zone === 'docker' && !document.querySelector('.afold-bg')) renderZone(); };
  cb.onErr = (m) => { Z.dockImgBusy = false; Z.dockImg = { images: [], disk: [], err: m, at: Date.now() }; if (Z.zone === 'docker') renderZone(); };
  dispCall({ op: 'dockerimages' }, cb);
}
setInterval(() => { if (zonesActive() && Z.zone === 'docker' && !document.hidden) dockerLoad(); }, 4000);
const dockDo = (msg, ok) => { const cb = (d) => { if (d?.containers) Z.docker = d; ok?.(d); renderZone(); }; dispCall(msg, cb); };

function zDocker(stage, ctx) {
  const D = Z.docker; dockerLoad();
  const page = div('kpage');
  if (!D) { page.append(div('skel', ''), div('skel', '')); stage.append(page); return; }
  if (!D.running) { // engine is off: one big card to start it
    const c = div('knone'); c.append(iconSvg('container', 46), div('knone-t', D.error || 'Docker is not running'));
    const go = el('button', 'fbtn main big'); go.append(iconSvg('play', 18), span('', 'start Docker Desktop'));
    go.onclick = () => { vibrate(10); go.lastChild.textContent = 'starting… (about a minute)'; dispCall({ op: 'dockerdesktop', what: 'start' }, () => toast('Docker Desktop is starting on the pc')); };
    c.append(go); page.append(c); stage.append(page); return;
  }
  const tab = LS.get('dockTab', 'containers');
  const bar = div('kbar');
  const seg = div('wseg fseg');
  const up = D.containers.filter((c) => c.state === 'running').length;
  for (const [id, label, icon] of [['containers', `containers · ${up}/${D.containers.length} up`, 'container'], ['images', 'images & disk', 'image']]) {
    const x = el('button', 'wsegb' + (tab === id ? ' on' : '')); x.append(iconSvg(icon, 14), span('', label));
    x.onclick = () => { vibrate(6); LS.set('dockTab', id); renderZone(); }; seg.append(x);
  }
  bar.append(seg);
  page.append(bar);
  if (tab === 'images') dockerImagesView(page); else dockerContainersView(page, D);
  stage.append(page);
}

function dockerContainersView(page, D) {
  const list = div('klist');
  // compose projects together; lone containers at the end
  const groups = new Map();
  for (const c of [...D.containers].sort((a, b) => (b.state === 'running') - (a.state === 'running') || a.name.localeCompare(b.name))) {
    const k = c.project || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c);
  }
  const keys = [...groups.keys()].sort((a, b) => (!a) - (!b) || groups.get(b).some((c) => c.state === 'running') - groups.get(a).some((c) => c.state === 'running') || a.localeCompare(b));
  for (const k of keys) {
    const cs = groups.get(k); const on = cs.filter((c) => c.state === 'running').length;
    const g = div('kgroup');
    const h = div('kg-h'); h.append(iconSvg(k ? 'layers' : 'container', 14), span('kg-n', k || 'single containers'), span('kg-c' + (on ? ' on' : ''), `${on}/${cs.length} running`));
    if (k) {
      const act = el('button', 'kg-b', on ? 'stop all' : 'start all');
      act.onclick = () => { vibrate(10); act.textContent = on ? 'stopping…' : 'starting…'; dockDo({ op: 'dockerproject', project: k, what: on ? 'stop' : 'start' }, () => toast(`${k}: ${on ? 'stopped' : 'started'}`)); };
      h.append(act);
    }
    g.append(h);
    const grid = div('kcards');
    for (const c of cs) grid.append(dockerCard(c));
    g.append(grid); list.append(g);
  }
  if (!D.containers.length) list.append(div('fempty', 'no containers yet'));
  page.append(list);
}

function dockerCard(c) {
  const run = c.state === 'running';
  const x = div('kcard' + (run ? ' on' : c.state === 'exited' ? '' : ' warn'));
  const h = div('kc-h'); h.append(span('kc-dot', ''), span('kc-n', c.service || c.name));
  const act = el('button', 'kc-play'); act.append(iconSvg(run ? 'stop' : 'play', 14)); act.title = run ? 'stop' : 'start';
  act.onclick = (e) => { e.stopPropagation(); vibrate(10); act.classList.add('busy'); dockDo({ op: 'dockerdo', id: c.id, what: run ? 'stop' : 'start' }, () => toast(`${c.name} ${run ? 'stopped' : 'started'}`)); };
  h.append(act); x.append(h);
  x.append(div('kc-i', c.image), div('kc-s', run ? c.status.replace(/^Up /, 'up ') : c.status.replace(/^Exited \((\d+)\) (.*)/, (m, code, when) => `stopped ${when}${code !== '0' ? ` · code ${code}` : ''}`)));
  if (run && c.mem) {
    const m = div('kc-m'); const b1 = div('kc-bar'); const f1 = div(); f1.style.width = Math.min(100, c.cpu) + '%'; b1.append(f1);
    m.append(span('', `cpu ${c.cpu.toFixed(1)}%`), b1, span('', c.mem)); x.append(m);
  }
  if (c.ports.length) {
    const ps = div('kc-p');
    for (const p of c.ports.slice(0, 3)) {
      const [host] = p.split(':'); const b = el('button', 'kport', `:${host}`); b.title = `open localhost:${host} on the pc`;
      b.onclick = (e) => { e.stopPropagation(); vibrate(8); dispCall({ op: 'webopen', url: `http://localhost:${host}` }, () => toast(`opened localhost:${host} on the pc`)); };
      ps.append(b);
    }
    x.append(ps);
  }
  x.onclick = () => { vibrate(8); dockerSheet(c); };
  return x;
}

/** One container: start / stop / restart, its logs, a shell on the PC. */
function dockerSheet(c) {
  const run = c.state === 'running';
  appSheet('', (sh, close) => {
    sh.classList.add('fmenu', 'kmenu'); sh.querySelector('.alabel')?.remove();
    const head0 = div('fmh'); const ic = div('ficon'); ic.append(iconSvg('container', 30)); ic.classList.toggle('on', run);
    const t = div('fmh-t'); t.append(div('fmh-n', c.name), div('fmh-d', run ? c.status : c.status.split(')')[0] + ')'), div('fmh-p', c.image + (c.project ? ` · ${c.project}` : '')));
    head0.append(ic, t); sh.append(head0);
    const g = div('fmg');
    const tile = (icon, label, fn, cls = '') => { const b = el('button', 'fmt ' + cls); b.append(iconSvg(icon, 20), span('fmt-l', label)); b.onclick = () => { vibrate(8); fn(); }; g.append(b); };
    const act = (what, msg) => () => { close(); dockDo({ op: 'dockerdo', id: c.id, what }, () => toast(`${c.name} ${msg}`)); };
    if (run) { tile('stop', 'stop', act('stop', 'stopped'), 'main'); tile('restart', 'restart', act('restart', 'restarted')); }
    else tile('play', 'start', act('start', 'started'), 'main');
    tile('logs', 'logs', () => { close(); dockerLogs(c); });
    tile('terminal', 'shell on pc', () => { if (!run) return toast('start it first', true); close(); dispCall({ op: 'dockershell', id: c.id }, () => toast('terminal opened on the pc')); });
    sh.append(g);
  });
}

/** Logs: the last 200 lines, newest at the bottom, refreshed every 2 s while open. */
function dockerLogs(c) {
  appSheet('', (sh, close) => {
    sh.classList.add('klogs'); sh.querySelector('.alabel')?.remove();
    const h = div('kl-h'); h.append(iconSvg('logs', 16), span('kl-n', c.name), span('kl-live', '● live'));
    const x = el('button', 'kl-x', '✕'); x.onclick = () => { clearInterval(tick); close(); }; h.append(x);
    const box = el('pre', 'kl-box', 'loading…');
    let stick = true; box.addEventListener('scroll', () => { stick = box.scrollTop + box.clientHeight > box.scrollHeight - 30; }, { passive: true });
    const load = () => {
      if (!document.body.contains(box)) return clearInterval(tick);
      const cb = (d) => {
        const txt = d.lines.map((l) => l.replace(/^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)\.\d+Z /, '$2  ')).join('\n') || '(no output yet)';
        if (box.textContent !== txt) { box.textContent = txt; if (stick) box.scrollTop = box.scrollHeight; }
      };
      cb.onErr = (m) => { box.textContent = m; clearInterval(tick); };
      dispCall({ op: 'dockerlogs', id: c.id, tail: 200 }, cb);
    };
    const tick = setInterval(load, 2000); load();
    sh.append(h, box);
  });
}

function dockerImagesView(page) {
  const I = Z.dockImg; dockerImages();
  const wrap = div('kimg');
  if (!I) { wrap.append(div('skel', '')); page.append(wrap); return; }
  // disk: what docker uses, and what a clean-up would free
  const disk = div('kdisk');
  const names = { Images: 'images', Containers: 'containers', 'Local Volumes': 'volumes', 'Build Cache': 'build cache' };
  for (const d of I.disk || []) {
    const c = div('kd'); c.append(div('kd-n', names[d.type] || d.type), div('kd-s', d.size), div('kd-f', d.type === 'Local Volumes' ? `${d.count} · your data, kept safe` : `${String(d.free).replace(/\s*\(.*/, '')} can be freed`));
    disk.append(c);
  }
  const clean = el('button', 'kclean'); clean.append(iconSvg('broom', 18), span('', 'clean up'));
  clean.onclick = () => dockerPruneConfirm(I);
  disk.append(clean);
  wrap.append(disk);
  const list = div('kimgs');
  for (const im of (I.images || []).sort((a, b) => b.used - a.used)) {
    const r = div('kim' + (im.used ? ' used' : ''));
    r.append(iconSvg('image', 16), span('kim-n', im.repo === '<none>' ? '(untagged)' : im.repo), span('kim-t', im.tag === '<none>' ? '' : im.tag), span('kim-s', im.size), span('kim-c', im.created.replace(' ago', '')));
    if (im.used) r.append(span('kim-u', 'in use'));
    else { const rm = el('button', 'kim-rm'); rm.append(iconSvg('trash', 14)); rm.onclick = () => dockerRmiConfirm(im); r.append(rm); }
    list.append(r);
  }
  if (I.err) list.append(div('fempty', I.err));
  wrap.append(list); page.append(wrap);
}

/** The shared "are you sure?" box (same look as delete on the files page). */
function dockerConfirm(title, what, note, yesLabel, fn, icon = 'trash') {
  appSheet('', (sh, close) => {
    sh.classList.add('fconf'); sh.querySelector('.alabel')?.remove();
    const ic = div('fconf-i' + (icon === 'download' ? ' calm' : '')); ic.append(iconSvg(icon, 26));
    const w = div('fconf-f'); w.append(iconSvg(icon === 'trash' ? 'image' : 'play', 20), span('fconf-n', what));
    sh.append(ic, div('fconf-t', title), w, div('fconf-m', note));
    const row = div('fconf-b');
    const no = el('button', 'fconf-no', 'cancel'); no.onclick = close;
    const yes = el('button', 'fconf-yes' + (icon === 'download' ? ' calm' : '')); yes.append(iconSvg(icon, 15), span('', yesLabel));
    yes.onclick = () => { vibrate(15); close(); fn(); };
    row.append(no, yes); sh.append(row);
  });
}
function dockerRmiConfirm(im) {
  dockerConfirm('Remove this image?', `${im.repo}:${im.tag} · ${im.size}`, 'It can be downloaded again later. Images a container uses are never removed.', 'remove',
    () => { toast('removing…'); dispCall({ op: 'dockerrmi', id: im.id }, (d) => { Z.dockImg = { ...d, at: Date.now() }; toast('image removed'); renderZone(); }); });
}
function dockerPruneConfirm(I) {
  const free = (I.disk || []).filter((d) => d.type !== 'Local Volumes').map((d) => String(d.free).replace(/\s*\(.*/, '')).filter((x) => !/^0B$/.test(x)).join(' + ');
  dockerConfirm('Clean up Docker?', `up to ${free || 'a little'}`, 'Removes stopped containers, unused networks, untagged images and the build cache. Your volumes (database data) and tagged images stay.', 'clean up',
    () => { toast('cleaning up… this can take a minute'); dispCall({ op: 'dockerprune' }, (d) => { Z.dockImg = { ...d, at: Date.now() }; toast(`freed ${d.freed}`); dockerLoad(true); renderZone(); }); });
}

// ------------------------------------------------------------------ media
function zMedia(stage, ctx) {
  const tabs = div('ztabs');
  for (const [id, label] of [['now', 'now playing'], ['lib', 'spotify library'], ['obs', 'obs']]) {
    const b = el('button', 'chip' + (Z.spotify.mediaTab === id ? ' on' : ''), label);
    b.onclick = () => { Z.spotify.mediaTab = id; LS.set('mediaTab', id); if (id === 'lib') spotifyInit(); if (id === 'obs') obsCall({ op: 'status' }); watch(); renderZone(); };
    tabs.append(b);
  }
  if (Z.spotify.mediaTab === 'lib') {
    for (const [id, label] of [['mine', 'mine'], ['following', 'following'], ['albums', 'albums'], ['recent', 'recent']]) {
      const b = el('button', 'chip' + (Z.spotify.kind === id ? ' on' : ''), id === 'recent' ? '' : label);
      if (id === 'recent') { b.append(iconSvg('clock', 15)); b.title = b.ariaLabel = 'recent'; }
      if (id === 'mine') tabs.append(div('ztabs-sp'));
      b.onclick = () => { Z.spotify.open = null; Z.spotify.kind = id; LS.set('spKind', id); spotifyLoad(); renderZone(); };
      tabs.append(b);
    }
    const re = el('button', 'chip' + (Z.spotify.refreshing ? ' spin' : '')); re.append(iconSvg('refresh', 15)); re.title = re.ariaLabel = 'refresh library';
    re.onclick = () => {
      if (Z.spotify.refreshing) return;
      vibrate(8); Z.spotify.refreshing = true; re.classList.add('spin');
      const t0 = Date.now();
      if (Z.spotify.open) { const o = Z.spotify.open; Z.spotify.open = { ...o, items: [], total: null, next: 0, busy: false, error: '' }; songsMore(Z.spotify.open); }
      spotifyLoad(true, (n, err) => setTimeout(() => { Z.spotify.refreshing = false; renderZone(); toast(err ? 'refresh failed · ' + err : `library updated · ${n} ${Z.spotify.kind === 'mine' ? 'yours' : Z.spotify.kind}`, !!err); }, Math.max(0, 500 - (Date.now() - t0)))); // spin long enough to see
    };
    tabs.append(re);
  }
  stage.append(tabs);
  requestAnimationFrame(fitTabs);
  if (Z.spotify.mediaTab === 'lib') { spotifyStage(stage); spotifyCtx(ctx); return; }
  if (Z.spotify.mediaTab === 'obs') { obsStage(stage); obsCtx(ctx); return; }

  const list = sources();
  const m = nowState();
  if (list.length > 1) stage.append(playerStrip(list, m));
  const np = card('np');
  const art = div('art');
  const artUrl = m && !m.none ? (m.image || Z.arts[m.key] || '') : '';
  if (artUrl) art.style.backgroundImage = `url("${artUrl}")`;
  else art.append(iconSvg('music', 40) || '');
  fadeArt(art, 'np', artUrl);
  const info = div('np-info');
  const where = m && !m.none ? ' · ' + appName(m.app) + (m.device ? ' on ' + m.device : '') : '';
  info.append(head(`now playing${where}`));
  if (Z.media === undefined && !list.length) { // first moments after opening: we don't know yet what is playing
    const t = div('np-title'); const t1 = div('skel'); t1.style.cssText = 'width:60%;height:14px'; t.append(t1);
    const a = div('np-artist'); const a1 = div('skel'); a1.style.cssText = 'width:40%;margin-top:4px'; a.append(a1);
    info.append(t, a); art.classList.add('skel');
  } else info.append(div('np-title', m && !m.none ? m.title || '—' : 'nothing playing'), div('np-artist dim', m && !m.none ? [m.artist, m.album].filter(Boolean).join(' · ') : 'start music on the pc'));
  const times = div('np-times dim');
  const pos = mediaPos();
  times.append(span('pos', fmtTime(pos)), span('', fmtTime(m?.duration)));
  const prog = div('prog');
  const fill = div('fill'); const knob = div('knob');
  const pct = m?.duration ? Math.min(100, pos / m.duration * 100) : 0;
  fill.style.width = pct + '%'; knob.style.left = pct + '%';
  prog.append(fill, knob);
  bindSeek(prog);
  const tr = div('transport');
  const tbtn = (icon, cls, op, arg, label) => {
    const b = el('button', 'tk ' + cls);
    b.setAttribute('aria-label', label);
    b.append(typeof icon === 'string' && ICONS[icon] ? iconSvg(icon, cls.includes('main') ? 24 : 18) : icon);
    b.onclick = () => { vibrate(10); mediaOp(op, arg); };
    return b;
  };
  const off = (b, on) => { if (!on) { b.disabled = true; b.classList.add('off'); } return b; };
  tr.append(
    off(tbtn(span(m?.shuffle ? 'c-green' : 'dim', '⇄'), 'flat', 'shuffle', m?.shuffle ? 0 : 1, 'shuffle'), m?.canShuffle !== false),
    off(tbtn('prev', '', 'prev', undefined, 'previous'), m?.canPrev !== false),
    tbtn(m?.playing ? 'pause' : 'play', 'main', 'toggle', undefined, 'play or pause'),
    off(tbtn('next', '', 'next', undefined, 'next'), m?.canNext !== false),
    off(tbtn(span(m?.repeat ? 'c-green' : 'dim', m?.repeat === 1 ? '↻1' : '↻'), 'flat', 'repeat', ((m?.repeat || 0) + 1) % 3, 'repeat'), m?.canRepeat !== false));
  info.append(times, prog, tr);
  np.append(art, info);

  const low = div('zrow low');
  const mix = card('mixer');
  mix.append(head('app mixer', `${Z.sessions.length} apps`));
  const selApp = m && !m.none ? appName(m.app) : '';
  const isSel = (s) => selApp && s.name.toLowerCase().replace(/\.exe$/, '') === selApp;
  for (const s of [...Z.sessions].sort((a, b) => isSel(b) - isSel(a)).slice(0, 5)) { const r = mixRow(s); if (isSel(s)) r.classList.add('sel'); mix.append(r); }
  if (!Z.sessions.length) mix.append(div('dim small', 'apps playing sound show here'));
  low.append(mix, upNext('zcard upnext', isSpotify(m)));
  stage.append(np, low);

  masterFader(ctx);
  if (Z.spotify.status?.connected) spotifyDevices(ctx);
}

/** Every player: each PC media session (Spotify, browser tabs, VLC...) plus Spotify playing on another device. */
function sources() {
  const out = (Z.mlist || []).map((x) => ({ ...x, src: 'pc', id: x.aumid + '#' + x.idx }));
  const n = Z.spotify.now;
  if (n) {
    const here = out.find((x) => /spotify/i.test(x.aumid));
    const sp = { src: 'sp', id: 'sp', app: 'spotify', aumid: 'spotify', title: n.title, artist: n.artist, album: n.album, image: n.image,
      playing: n.playing, position: n.position, duration: n.duration, at: n.at || Date.now(), shuffle: n.shuffle,
      repeat: n.repeat === 'track' ? 1 : n.repeat === 'context' ? 2 : 0, canSeek: true, key: 'sp:' + n.uri, device: n.device };
    const pcDev = (Z.spotify.devices || []).find((d) => d.pc);
    const onPc = !n.device || !pcDev || pcDev.name === n.device;
    // Windows sometimes has no cover for Spotify: borrow Spotify's own when it is the same song.
    if (here && onPc) { here.device = n.device; if (!here.hasArt && here.title === n.title) here.image = n.image; }
    else out.push(sp);
  }
  return out;
}
const isSpotify = (m) => !!m && !m.none && /spotify/i.test(m.aumid || m.app || '');
/** The player the big card shows: the one the user picked, else whatever plays, else the first. */
function nowState() {
  const list = sources();
  if (!list.length) return Z.media && !Z.media.none ? Z.media : { none: true };
  return list.find((x) => x.id === Z.msel) || list.find((x) => x.playing) || list.find((x) => isSpotify(x)) || list[0];
}
function pickPlayer(x) { Z.msel = x.id; LS.set('msel', x.id); vibrate(8); renderZone(); }
function playerStrip(list, cur) {
  const row = div('players');
  for (const x of list) {
    const p = el('div', 'player' + (x.id === cur.id ? ' on' : '') + (x.playing ? ' live' : ''));
    const eq = div('eq'); for (let i = 0; i < 3; i++) eq.append(div());
    const txt = div('ptxt');
    txt.append(div('papp', appName(x.app) + (x.src === 'sp' && x.device ? ' · ' + x.device : '')), div('ptitle dim', x.title || '—'));
    const pp = el('button', 'pp'); pp.append(iconSvg(x.playing ? 'pause' : 'play', 14));
    pp.setAttribute('aria-label', 'play or pause ' + appName(x.app));
    pp.onclick = (e) => { e.stopPropagation(); vibrate(10); playerOp(x, 'toggle'); };
    p.append(eq, txt, pp);
    p.setAttribute('role', 'button');
    p.onclick = () => pickPlayer(x);
    row.append(p);
  }
  return row;
}
const appName = (a) => {
  let s = String(a || '').replace(/\.exe$/i, '');
  if (s.includes('!')) s = s.split('!').pop();
  return s.split(/[\\/]/).pop().toLowerCase();
};
function mediaPos() {
  const m = nowState();
  if (!m || m.none) return 0;
  const p = m.position + (m.playing ? (Date.now() - m.at) / 1000 : 0);
  return m.duration ? Math.min(m.duration, p) : p;
}
function playerOp(x, op, arg) {
  if (!x || x.none) return;
  if (x.src === 'sp') {
    spotifyCall({ op: 'control', action: op, arg }, () => { setTimeout(spotifyNow, 500); setTimeout(spotifyNow, 1500); }, (msg) => toast(msg, true));
    return;
  }
  send({ t: 'media', op, arg, idx: x.idx, app: x.aumid, rid: newRid() });
  if (isSpotify(x)) setTimeout(spotifyNow, 900);
}
function mediaOp(op, arg) { playerOp(nowState(), op, arg); }
/** Spotify transport from the library tab: its PC app when open, else the Web API. */
function spotifyOpNow(op) {
  const here = sources().find((x) => isSpotify(x));
  if (here) playerOp(here, op); else spotifyCall({ op: 'control', action: op }, () => setTimeout(spotifyNow, 600), (msg) => toast(msg, true));
}
function bindSeek(prog) {
  prog.addEventListener('pointerdown', (e) => {
    const m = nowState();
    if (!m?.duration || !m.canSeek) return;
    const r = prog.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    mediaOp('seek', Math.round(f * m.duration));
    m.position = f * m.duration; m.at = Date.now();
    tickMedia();
  });
}
function tickMedia() {
  if (!zonesActive() || Z.zone !== 'media' || Z.spotify.mediaTab !== 'now') return;
  const m = nowState();
  const pos = mediaPos();
  const pct = m?.duration ? Math.min(100, pos / m.duration * 100) : 0;
  const f = root.querySelector('.prog .fill'); const k = root.querySelector('.prog .knob'); const t = root.querySelector('.np-times .pos');
  if (f) f.style.width = pct + '%';
  if (k) k.style.left = pct + '%';
  if (t) t.textContent = fmtTime(pos);
}
setInterval(tickMedia, 1000);

function mixRow(s) {
  const r = div('mrow' + (s.muted ? ' muted' : ''));
  const name = el('button', 'mname', s.name);
  name.onclick = () => send({ t: 'appvol', name: s.name, muted: !s.muted }, true);
  const bar = div('mbar');
  const fill = div('mfill'); fill.style.width = s.level + '%';
  const val = span('mval dim', s.muted ? 'mute' : String(s.level));
  bar.append(fill);
  const colors = ['var(--green)', 'var(--cyan)', 'var(--magenta)', 'var(--amber)', 'var(--red)'];
  fill.style.background = colors[Math.abs([...s.name].reduce((a, c) => a + c.charCodeAt(0), 0)) % colors.length];
  let t = null;
  const set = (e) => {
    const rc = bar.getBoundingClientRect();
    const lvl = Math.round(Math.max(0, Math.min(1, (e.clientX - rc.left) / rc.width)) * 100);
    fill.style.width = lvl + '%'; val.textContent = lvl; s.level = lvl;
    clearTimeout(t); t = setTimeout(() => send({ t: 'appvol', name: s.name, level: lvl }, true), 90);
  };
  dragOn(bar, set);
  r.append(name, bar, val);
  return r;
}

/** Pointer drag helper: calls fn on down and move, holds the pointer. */
function dragOn(target, fn) {
  target.addEventListener('pointerdown', (e) => {
    Z.drag = true; target.setPointerCapture(e.pointerId); fn(e);
    const move = (ev) => fn(ev);
    const up = () => { Z.drag = false; target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); target.removeEventListener('pointercancel', up); };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  });
}

function masterFader(ctx) {
  const v = state.volume;
  ctx.append(head('master', v?.muted ? span('c-amber', 'muted') : ''));
  const row = div('master');
  const fader = div('fader');
  const fill = div('ffill'); const cap = div('fcap');
  for (const t of [25, 50, 75]) { const tick = div('tick'); tick.style.bottom = t + '%'; fader.append(tick); }
  fader.append(fill, cap);
  const side = div('mside');
  const num = div('mnum c-green', v ? String(v.level) : '--');
  const show = (lvl) => { fill.style.height = lvl + '%'; cap.style.bottom = `calc(${lvl}% - 3px)`; num.textContent = lvl; };
  tween('master', v?.level ?? 0, (x) => show(Math.round(x)), 300);
  let t = null;
  dragOn(fader, (e) => {
    if (tweens.master) cancelAnimationFrame(tweens.master.raf);
    const r = fader.getBoundingClientRect();
    const lvl = Math.round(Math.max(0, Math.min(1, (r.bottom - e.clientY) / r.height)) * 100);
    show(lvl);
    if (state.volume) state.volume.level = lvl;
    clearTimeout(t); t = setTimeout(() => send({ t: 'volume', op: 'set', level: lvl }), 80);
  });
  const btns = div('mbtns');
  const mb = (label, fn) => { const b = el('button', 'chip', label); b.onclick = () => { vibrate(8); fn(); }; return b; };
  btns.append(
    mb(v?.muted ? 'unmute' : 'mute', () => send({ t: 'volume', op: v?.muted ? 'unmute' : 'mute' })),
    mb('−5', () => send({ t: 'volume', op: 'set', level: Math.max(0, (state.volume?.level || 0) - 5) })),
    mb('+5', () => send({ t: 'volume', op: 'set', level: Math.min(100, (state.volume?.level || 0) + 5) })));
  // The deck's "mic" key (Win+Alt+K by default) as a chip; Windows doesn't report the mute state, so no on/off look.
  const page = zonePage('media');
  const micKey = page?.buttons.find((b) => b && /^mic/i.test(b.label || ''));
  if (micKey) { const c = el('button', 'chip', 'mic'); c.onclick = () => pressButton(micKey, page, c); btns.append(c); }
  side.append(num, div('dim small', 'percent'), btns);
  row.append(fader, side);
  ctx.append(row);
}
/** Spotify Connect devices: where it plays now, tap another to move the music there. */
function spotifyDevices(ctx) {
  const list = Z.spotify.devices || [];
  ctx.append(head('spotify devices', el('button', 'like', '↻')));
  ctx.lastChild.querySelector('button').onclick = () => spotifyDevicesLoad(true);
  const box = div('devs');
  for (const d of list) {
    const b = el('button', 'dev' + (d.active ? ' on' : ''));
    b.append(span('dtype', DEV_ICON[d.type] || '•'), span('dname', d.name + (d.pc ? ' (this pc)' : '')), span('dim', d.active ? (Z.spotify.now?.playing ? '▶' : 'Ⅱ') : ''));
    if (d.restricted) b.disabled = true;
    b.onclick = () => {
      if (d.active) return;
      vibrate(12); toast('moving music to ' + d.name + '…');
      spotifyCall({ op: 'transfer', id: d.id }, () => { for (const x of list) x.active = x.id === d.id; Z.msel = 'sp'; renderZone(); setTimeout(spotifyNow, 900); setTimeout(() => spotifyDevicesLoad(true), 1500); }, (msg) => toast(msg, true));
    };
    box.append(b);
  }
  if (!list.length) box.append(div('dim small', 'open spotify on any device to see it here'));
  ctx.append(box);
}
const DEV_ICON = { Computer: '▭', Smartphone: '▯', Speaker: '◉', TV: '▣', Tablet: '▯', AVR: '◉', CastAudio: '◉', CastVideo: '▣' };
let devAt = 0;
function spotifyDevicesLoad(force) {
  if (!Z.spotify.status?.connected || (!force && Date.now() - devAt < 9000)) return;
  devAt = Date.now();
  spotifyCall({ op: 'devices' }, (list) => {
    const before = JSON.stringify(Z.spotify.devices);
    Z.spotify.devices = list || [];
    if (before !== JSON.stringify(Z.spotify.devices) && zonesActive() && Z.zone === 'media' && !Z.drag) renderZone();
  }, () => {});
}
function updateMaster() {
  if (!zonesActive() || Z.zone !== 'media' || Z.drag) return;
  // obs: skip while the setup form shows, a redraw would wipe the password being typed
  if (Z.spotify.mediaTab === 'now' || (Z.spotify.mediaTab === 'obs' && Z.obs?.connected)) renderZone();
}

// ------------------------------------------------------------------ obs
let obsRid = 0;
const obsWait = new Map();
function obsCall(msg, cb) {
  const rid = 'obs' + (++obsRid);
  obsWait.set(rid, cb || null);
  if (!send({ t: 'obs', rid, ...msg })) obsWait.delete(rid);
}
const fmtMs = (ms) => { const t = Math.floor((ms || 0) / 1000); const h = Math.floor(t / 3600); const mm = String(Math.floor(t / 60) % 60).padStart(2, '0'); const ss = String(t % 60).padStart(2, '0'); return (h ? h + ':' : '') + mm + ':' + ss; };
function obsDo(op, arg, label) { vibrate(12); obsCall({ op, arg }, (d) => { if (label) toast(label); }); }
function obsStage(stage) {
  const o = Z.obs;
  if (!o) { stage.append(div('dim pad', 'checking obs…')); return; }
  if (!o.connected) { stage.append(obsSetup(o)); return; }
  const row = div('zrow obs-row');
  const rec = el('button', 'obs-big rec' + (o.rec.active ? ' live' : ''));
  rec.append(span('dot'), div('ob-l', o.rec.active ? (o.rec.paused ? 'paused' : 'recording') : 'record'), div('ob-t', o.rec.active ? fmtMs(o.rec.ms) : 'tap to start'));
  rec.onclick = () => obsDo('record', undefined, o.rec.active ? 'recording stopped' : 'recording…');
  const pause = el('button', 'obs-big' + (o.rec.paused ? ' on' : ''));
  pause.append(div('ob-l', o.rec.paused ? 'resume' : 'pause'), div('ob-t', 'recording'));
  if (!o.rec.active) pause.disabled = true;
  pause.onclick = () => obsDo('recpause');
  const str = el('button', 'obs-big stream' + (o.stream.active ? ' live' : ''));
  str.append(span('dot'), div('ob-l', o.stream.active ? 'live' : 'stream'), div('ob-t', o.stream.active ? fmtMs(o.stream.ms) + ' · hold to end' : 'hold to start'));
  str.onclick = () => toast(o.stream.active ? 'hold to end the stream' : 'hold to go live');
  onLongPress(str, () => obsDo('stream', undefined, o.stream.active ? 'ending stream…' : 'going live…'), 700);
  const cam = el('button', 'obs-big' + (o.vcam ? ' on' : ''));
  cam.append(div('ob-l', 'virtual cam'), div('ob-t', o.vcam ? 'on' : 'off'));
  cam.onclick = () => obsDo('vcam');
  row.append(rec, pause, str, cam);
  const sc = card('obs-scenes');
  sc.append(head('scenes', span('dim', o.scene ? 'live: ' + o.scene : '')));
  const n = o.scenes.length;
  const g = div('zgrid' + (n && n <= 8 ? ' fill' : '') + (n && n <= 4 ? ' few' : ''));
  g.style.gridTemplateColumns = 'repeat(' + (n && n < 4 ? n : 4) + ', minmax(0, 1fr))';
  for (const name of o.scenes) {
    const b = el('button', 'scene' + (name === o.scene ? ' on' : ''), name);
    b.onclick = () => { if (name !== o.scene) { o.scene = name; renderZone(); obsDo('scene', name); } };
    g.append(b);
  }
  if (!o.scenes.length) g.append(div('dim small', 'no scenes'));
  sc.append(g);
  stage.append(row, sc);
}
function obsSetup(o) {
  const box = card('setup');
  box.append(head('connect obs', o.error ? span('c-amber', 'not connected') : 'one-time setup'));
  if (o.error) box.append(div('c-amber small', o.error));
  const ol = el('ol');
  const li = (html) => { const l = el('li'); l.innerHTML = html; ol.append(l); };
  li('Open <b>OBS Studio</b> on the PC.');
  li('In OBS: <b>Tools › WebSocket Server Settings</b>, tick <b>Enable WebSocket server</b>.');
  li('Click <b>Show Connect Info</b> and type the server password below.');
  const row = div('zrow');
  const pw = el('input', 'f-input');
  pw.type = 'password'; pw.placeholder = o.hasPassword ? 'password saved · type to change' : 'obs websocket password';
  pw.autocapitalize = 'off'; pw.spellcheck = false;
  const btn = el('button', 'chip on', 'connect');
  btn.onclick = () => {
    const msg = { op: 'config' };
    if (pw.value) msg.password = pw.value;
    obsCall(msg, (st) => { Z.obs = st; toast('connecting to obs…'); setTimeout(() => obsCall({ op: 'status' }), 600); });
  };
  row.append(pw, btn);
  box.append(ol, row, div('dim small', 'The password stays on your PC (' + (o.url || 'ws://127.0.0.1:4455') + ').'));
  return box;
}
function obsCtx(ctx) {
  const o = Z.obs;
  ctx.append(head('obs audio', o?.connected ? span('c-green', 'connected') : span('dim', 'offline')));
  const box = div('devs');
  for (const a of o?.connected ? o.audio || [] : []) {
    const b = el('button', 'dev' + (a.muted ? ' muted' : ' on'));
    b.append(span('dtype', a.muted ? '✕' : '●'), span('dname', a.name), span('dim', a.muted ? 'muted' : 'live'));
    b.onclick = () => { a.muted = !a.muted; renderZone(); obsDo('mute', a.name); };
    box.append(b);
  }
  if (o?.connected && !(o.audio || []).length) box.append(div('dim small', 'no audio sources'));
  ctx.append(box);
  masterFader(ctx);
}

// ------------------------------------------------------------------ spotify
let spRid = 0;
const spWait = new Map();
function spotifyCall(msg, cb, onErr) {
  const rid = 'sp' + (++spRid);
  spWait.set(rid, { cb, onErr });
  if (!send({ t: 'spotify', rid, ...msg })) spWait.delete(rid);
}
function spotifyInit() {
  spotifyCall({ op: 'status' }, (st) => {
    Z.spotify.status = st;
    if (st.connected) { spotifyLoad(); spotifyNow(); }
    renderZone();
  });
}
function spotifyLoad(fresh, done) {
  const kind = Z.spotify.kind;
  if (!Z.spotify.status?.connected) return done?.(0, 'spotify not connected');
  if (fresh) Z.spotify.items = {}; // the other lists reload fresh when opened
  (Z.spotify.askedAt ||= {})[kind] = Date.now();
  spotifyCall({ op: 'library', kind, fresh }, (d) => {
    Z.spotify.items[d.kind] = d.items; renderZone(); done?.(d.items.length);
    for (const it of d.items.slice(0, 20)) if (it.image) new Image().src = it.image; // warm the covers so the page opens with pictures
  },
    (msg) => { Z.spotify.items[kind] = { error: msg }; renderZone(); done?.(0, msg); });
}
function spotifyNow() {
  if (!Z.spotify.status?.connected) return;
  spotifyCall({ op: 'now' }, (d) => {
    const before = JSON.stringify({ ...Z.spotify.now, position: 0, at: 0 });
    Z.spotify.now = d.none ? null : { ...d, at: Date.now() };
    if (zonesActive() && Z.zone === 'media' && Z.spotify.mediaTab !== 'obs') queueLoad();
    if (zonesActive() && Z.zone === 'media' && !Z.drag && before !== JSON.stringify({ ...Z.spotify.now, position: 0, at: 0 })) renderZone();
  }, () => {});
}

// A request can get lost when the phone wakes up or the connection blinks: the library then showed grey boxes forever.
// While the library is on screen and still empty, ask again every 4 s.
setInterval(() => {
  const S = Z.spotify;
  if (!zonesActive() || Z.zone !== 'media' || S.mediaTab !== 'lib' || document.hidden || !state.connected) return;
  if (!S.status) return spotifyInit();
  if (S.status.connected && !S.open && !S.items[S.kind] && Date.now() - (S.askedAt?.[S.kind] || 0) > 4000) spotifyLoad();
}, 2000);

/** Songs coming up in Spotify. Refetched when the song or shuffle changes, else every 20 s. */
function queueLoad() {
  const n = Z.spotify.now;
  if (!n) { Z.spotify.queue = null; return; }
  const key = [n.uri, n.context, n.shuffle].join('|');
  const q = Z.spotify.queueReq;
  if (q && q.key === key && Date.now() - q.at < 20000) return;
  Z.spotify.queueReq = { key, at: Date.now() };
  const show = (val) => {
    const before = JSON.stringify(Z.spotify.queue);
    Z.spotify.queue = val;
    if (before !== JSON.stringify(val) && zonesActive() && Z.zone === 'media' && Z.spotify.mediaTab !== 'obs' && !Z.drag) renderZone();
  };
  spotifyCall({ op: 'queue' }, (d) => show(d.items), () => show('error'));
}
function upNext(cls, spotify = true) {
  const box = div(cls);
  box.append(head('up next'));
  const list = div('qlist');
  const q = Z.spotify.queue;
  if (!spotify || !Z.spotify.status?.connected || !Z.spotify.now) list.append(div('dim small', 'queue is only available for Spotify'));
  else if (!Array.isArray(q)) { if (q) list.append(div('dim small', 'could not load the queue')); else skelRows(list, 4, 'qrow'); }
  else if (!q.length) list.append(div('dim small', 'nothing in the queue'));
  else {
    for (const t of q) {
      const r = div('qrow');
      const a = div('qart');
      if (t.art) a.style.backgroundImage = `url("${t.art}")`;
      const tx = div('qtxt');
      tx.append(div('qname', t.name), div('qsub dim', t.artist));
      r.append(a, tx);
      const i = q.indexOf(t);
      r.onclick = () => {
        if (r.classList.contains('busy')) return;
        vibrate(10); r.classList.add('busy');
        spotifyCall({ op: 'control', action: 'skip', arg: i + 1 }, () => { setTimeout(spotifyNow, 500); setTimeout(queueLoad, 900); }, (msg) => { r.classList.remove('busy'); toast(msg, true); });
      };
      list.append(r);
    }
  }
  // Only whole rows: hide any row the box would cut in half.
  requestAnimationFrame(() => { for (const r of list.children) r.hidden = r.offsetTop + r.offsetHeight > list.clientHeight; });
  // the next song started (the old 2nd is now 1st): slide the list up by one row
  const head0 = Array.isArray(q) && q[0] ? q[0].name : '';
  if (MOTION && head0 && Z.qHead && head0 !== Z.qHead && Z.qPrev?.[1] === head0) list.classList.add('q-shift');
  if (head0) { Z.qHead = head0; Z.qPrev = q.map((t) => t.name); }
  box.append(list);
  return box;
}

/** Loading placeholders for the media page: shimmering covers and song rows. */
function skelCovers(box, n = 10) {
  for (let i = 0; i < n; i++) { const c = div('cover skel-cover'); const im = div('cimg skel'); c.append(im); box.append(c); }
}
function skelRows(box, n = 5, cls = 'song') {
  for (let i = 0; i < n; i++) {
    const r = div(cls + ' skel-song'); const a = div('qart skel'); const t = div('qtxt');
    const l1 = div('skel'); l1.style.width = 40 + (i * 17) % 35 + '%'; const l2 = div('skel'); l2.style.width = 25 + (i * 11) % 20 + '%'; l2.style.marginTop = '5px';
    t.append(l1, l2); r.append(a, t); box.append(r);
  }
}

function spotifyStage(stage) {
  const st = Z.spotify.status;
  if (!st) { const g = div('covers'); skelCovers(g); stage.append(g); return; }
  if (!st.connected) { stage.append(spotifySetup(st)); return; }
  if (Z.spotify.open) { songStage(stage, Z.spotify.open); return; }
  const items = Z.spotify.items[Z.spotify.kind];
  const grid = div('covers');
  if (!items) skelCovers(grid);
  else if (items.error) grid.append(div('c-red pad', items.error));
  else {
    const ctxUri = Z.spotify.now?.context;
    for (const it of items) {
      const c = el('button', 'cover' + (ctxUri && ctxUri === it.uri ? ' playing' : '') + (Z.spotify.selected?.uri === it.uri ? ' sel' : ''));
      const img = div('cimg');
      if (it.image) img.style.backgroundImage = `url("${it.image}")`;
      else { img.classList.add('liked'); img.textContent = it.liked ? '♥' : '♪'; }
      c.append(img, span('cname', it.name));
      if (ctxUri && ctxUri === it.uri) c.append(span('badge', '▶ playing'));
      c.onclick = () => openSongs(it);
      onLongPress(c, () => { Z.spotify.selected = it; playItem(it, true); });
      grid.append(c);
    }
    if (!items.length) grid.append(div('dim pad', 'nothing here yet'));
  }
  stage.append(grid, div('dim small hint', `tap = songs · hold = shuffle${items?.length ? ' · ' + items.length + ' ' + (Z.spotify.kind === 'mine' ? 'yours' : Z.spotify.kind) : ''}`));
}
/** Songs inside a playlist or album: tap one to start the playlist from there. */
function openSongs(it) {
  vibrate(8);
  Z.spotify.selected = it;
  Z.spotify.open = { it, items: [], total: null, next: 0, busy: false, error: '', scroll: 0 };
  songsMore(Z.spotify.open);
  renderZone();
}
function songsMore(o) {
  if (o.busy || o.error || o.next === null) return;
  o.busy = true;
  const done = (patch) => {
    Object.assign(o, patch, { busy: false });
    if (Z.spotify.open === o && zonesActive() && Z.zone === 'media' && Z.spotify.mediaTab === 'lib') renderZone();
  };
  spotifyCall({ op: 'tracks', uri: o.it.uri, offset: o.next },
    (d) => done({ items: [...o.items, ...d.items], total: d.total, next: d.next }),
    (msg) => done({ error: /unknown spotify action/i.test(msg) ? 'restart Phone Deck on the PC to see the songs' : msg }));
}
function songStage(stage, o) {
  const top = div('zrow songtop');
  const back = el('button', 'chip', '← back');
  back.onclick = () => { Z.spotify.open = null; renderZone(); };
  const name = div('songname');
  name.append(div('np-t', o.it.name), div('dim small', o.total === null ? o.it.sub || '' : o.total + ' songs'));
  const play = el('button', 'chip on songplay', '▶ play'); play.onclick = () => playItem(o.it, false);
  const shuf = el('button', 'chip', '⇄ shuffle'); shuf.onclick = () => playItem(o.it, true);
  top.append(back, name, play, shuf);
  const list = div('songs');
  const cur = Z.spotify.now?.uri;
  for (const t of o.items) {
    if (!t.name) continue; // song removed from Spotify
    const r = el('button', 'song' + (t.uri === cur ? ' on' : ''));
    const a = div('qart');
    const img = t.art || o.it.image;
    if (img) a.style.backgroundImage = `url("${img}")`;
    const tx = div('qtxt');
    tx.append(div('qname', t.name), div('qsub dim', t.artist));
    r.append(a, tx, span('dim', fmtTime(t.duration)));
    r.onclick = () => {
      vibrate(12); toast('playing ' + t.name + '…');
      spotifyCall({ op: 'playTrack', uri: o.it.uri, track: t.uri, index: t.index }, () => { setTimeout(spotifyNow, 700); setTimeout(spotifyNow, 2000); }, (msg) => toast(msg, true));
    };
    list.append(r);
  }
  if (o.error) list.append(div('c-amber pad', o.error));
  else if (o.next !== null) { if (o.items.length) list.append(div('dim small pad', 'loading more…')); else skelRows(list, 8); }
  else if (!o.items.length) list.append(div('dim pad', 'no songs here'));
  // redraws rebuild the list, so keep where it was scrolled to
  list.onscroll = () => {
    o.scroll = list.scrollTop;
    if (list.scrollTop + list.clientHeight > list.scrollHeight - 200) songsMore(o);
  };
  stage.append(top, list);
  list.scrollTop = o.scroll;
}

function playItem(it, shuffle) {
  vibrate(12);
  toast(`${shuffle ? 'shuffling' : 'playing'} ${it.name}…`);
  spotifyCall({ op: 'play', uri: it.uri, shuffle }, (d) => { if (d?.device) toast('playing on ' + d.device); setTimeout(spotifyNow, 700); setTimeout(spotifyNow, 2000); }, (msg) => toast(msg, true));
  renderZone();
}

function spotifySetup(st) {
  const box = card('setup');
  box.append(head('connect spotify', 'one-time setup'));
  const ol = el('ol');
  const li = (html) => { const l = el('li'); l.innerHTML = html; ol.append(l); };
  li('On the PC, open <b>developer.spotify.com/dashboard</b> and create an app (any name).');
  li(`Add this Redirect URI: <code class="c-green">${st.redirectUri}</code>, and tick <b>Web API</b>.`);
  li('Copy the app\'s <b>Client ID</b> into the box below.');
  li('Tap connect: a Spotify sign-in opens on the PC. Approve it there.');
  const row = div('zrow');
  const input = el('input', 'f-input');
  input.placeholder = 'client id';
  input.value = state.settings.spotifyClientId || '';
  input.autocapitalize = 'off'; input.spellcheck = false;
  const btn = el('button', 'chip on', st.configured ? 'connect' : 'save & connect');
  btn.onclick = () => {
    const id = input.value.trim();
    if (!/^[0-9a-f]{32}$/i.test(id)) return toast('a client id is 32 letters and digits', true);
    send({ t: 'saveSettings', settings: { spotifyClientId: id } });
    state.settings.spotifyClientId = id;
    setTimeout(() => spotifyCall({ op: 'login' }, () => toast('approve the sign-in on the pc'), (m) => toast(m, true)), 300);
  };
  row.append(input, btn);
  box.append(ol, row, div('dim small', 'Spotify Premium is needed to start playback. The sign-in stays on your PC.'));
  return box;
}

function spotifyCtx(ctx) {
  const n = Z.spotify.now;
  ctx.append(head('now playing'));
  const r = div('zrow npm');
  const a = div('art sm');
  if (n?.image) a.style.backgroundImage = `url("${n.image}")`;
  fadeArt(a, 'npm', n?.image || '');
  r.append(a, (() => { const d = div(); d.append(div('np-t', n?.title || 'nothing playing'), div('dim small', n ? n.artist : '')); return d; })());
  ctx.append(r);
  const prog = div('prog thin');
  const f = div('fill'); f.style.width = n?.duration ? (n.position / n.duration * 100) + '%' : '0%';
  prog.append(f);
  const tr = div('transport sm');
  for (const [icon, op, cls] of [['prev', 'prev', ''], [n?.playing ? 'pause' : 'play', 'toggle', 'main'], ['next', 'next', '']]) {
    const b = el('button', 'tk ' + cls); b.append(iconSvg(icon, 16));
    b.onclick = () => { spotifyOpNow(op); setTimeout(spotifyNow, 700); };
    tr.append(b);
  }
  ctx.append(prog, div('npm-times dim'), tr);
  tickNpm();
  const sel = Z.spotify.selected;
  if (sel && !Z.spotify.open) {
    ctx.append(head('selected'), div('sel-name', sel.name), div('dim small', [sel.sub, sel.owner && 'by ' + sel.owner].filter(Boolean).join(' · ')));
    const row = div('zrow');
    const p = el('button', 'chip on grow', '▶ play'); p.onclick = () => playItem(sel, false);
    const s = el('button', 'chip grow', '⇄ shuffle'); s.onclick = () => playItem(sel, true);
    row.append(p, s);
    ctx.append(row);
  }
  if (Z.spotify.status?.connected) ctx.append(upNext('upnext'));
}
/** "1:42 / 4:45" under the small progress bar, moved on every second. */
function tickNpm() {
  const t = $z('.npm-times'); const n = Z.spotify.now;
  if (!t) return;
  const pos = n ? Math.min(n.duration || 0, n.position + (n.playing ? (Date.now() - n.at) / 1000 : 0)) : 0;
  t.textContent = n?.duration ? `${fmtTime(pos)} / ${fmtTime(n.duration)}` : '';
  const f = $z('.npm ~ .prog .fill'); if (f && n?.duration) f.style.width = (pos / n.duration * 100) + '%';
}
setInterval(() => { if (zonesActive()) tickNpm(); }, 1000);
setInterval(() => {
  if (!zonesActive() || Z.zone !== 'media' || !Z.spotify.status?.connected) return;
  spotifyNow();
  spotifyDevicesLoad();
}, 4000);

// ------------------------------------------------------------------ display
const screenName = (m) => (m.laptop ? 'laptop' : String(m.name || m.desc || 'screen').split(' ')[0]);

// ------------------------------------------------------------------ display
// Main area: one card per screen (live picture, its windows, laptop brightness), then a bar to snap the focused window.
// Right panel: switches, actions, workspaces, display mode.
const APP_NAMES = { code: 'VS Code', 'code - insiders': 'VS Code Insiders', chrome: 'Chrome', msedge: 'Edge', firefox: 'Firefox', brave: 'Brave',
  githubdesktop: 'GitHub Desktop', 'docker desktop': 'Docker', explorer: 'File Explorer', windowsterminal: 'Terminal', whatsapp: 'WhatsApp',
  spotify: 'Spotify', claude: 'Claude', obs64: 'OBS', notion: 'Notion', postman: 'Postman', figma: 'Figma', steam: 'Steam', discord: 'Discord' };
function prettyApp(a) {
  const k = String(a || '').toLowerCase();
  return APP_NAMES[k] || String(a || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
}



/**
 * One screen at a time: the shown screen is big, the other peeks at the side; swipe sideways to see it.
 * Shows the focused screen, unless you swiped to the other one yourself (until focus moves to another screen).
 */
function carousel(row, focusDev) {
  if (Z.dispFocus !== focusDev) { Z.dispFocus = focusDev; Z.dispView = focusDev; }
  const target = Z.dispView || focusDev;
  requestAnimationFrame(() => {
    // as big as fits: the full height (minus name and brightness lines), up to 86% of the width
    const W = row.clientWidth; const H = row.clientHeight;
    const w = Math.max(120, Math.min(W * 0.86, (H - 46) * 16 / 9));
    for (const c of row.children) if (c.classList.contains('nscr')) c.style.width = w + 'px';
    row.style.setProperty('--npad', Math.max(0, (W - w) / 2) + 'px');
    const t = [...row.children].find((c) => c.dataset.dev === target);
    if (t) row.scrollLeft = t.offsetLeft - (W - w) / 2;
  });
  let timer = null; let touched = false; // only a swipe by you changes which screen is shown, not our own scrolling
  row.addEventListener('touchstart', () => { touched = true; }, { passive: true });
  row.addEventListener('scroll', () => {
    if (!touched) return;
    clearTimeout(timer);
    timer = setTimeout(() => { // remember which screen is in the middle once the swipe settles
      const mid = row.scrollLeft + row.clientWidth / 2;
      const c = [...row.children].find((x) => x.offsetLeft <= mid && mid <= x.offsetLeft + x.offsetWidth);
      if (c?.dataset.dev) Z.dispView = c.dataset.dev;
    }, 150);
  }, { passive: true });
}

/** Display page: the screens with a few words and no boxes; the right panel keeps its tiles. */
function zDisplay(stage, ctx) {
  if (!Z.screens.length) send({ t: 'screens', rid: newRid() }, true);
  const wrap = div('nwrap');
  const row = div('nscreens');
  const fg = Z.windows.find((w) => w.fg);
  for (const m of [...Z.screens].sort((a, b) => a.x - b.x)) {
    const col = div('nscr' + (fg?.mon === m.dev ? ' focus' : ''));
    col.dataset.dev = m.dev;
    const shot = div('dthumb nthumb'); shot.dataset.dev = m.dev; paintThumb(shot); shotHold(shot, m.dev);
    shot.onclick = () => { if (Date.now() - (Z.shotAt || 0) < 1500) return; vibrate(8); liveView(m.dev); };
    const wins = Z.windows.filter((w) => w.mon === m.dev && !w.min).sort((a, b) => (b.fg - a.fg) || (b.w * b.h - a.w * a.h));
    const cap = div('ncap');
    cap.append(span('nname', m.laptop ? 'laptop' : screenName(m).toLowerCase()), span('nvd', vdName()));
    for (const w of wins.slice(0, 2)) { const b = el('button', 'nwin' + (w.fg ? ' fg' : ''), winLabel(w).toLowerCase()); b.onclick = () => { vibrate(8); winSheet(w); }; cap.append(b); }
    if (m.laptop) {
      // brightness hides behind a small sun; tap it for the full control
      const sun = el('button', 'nsun', m.bri >= 0 ? `☀ ${m.bri}%` : '☀');
      sun.onclick = () => { vibrate(8); briSheet(m, () => { sun.textContent = `☀ ${Math.max(0, m.bri ?? 0)}%`; }); };
      cap.append(span('ztabs-sp'), sun);
    }
    col.append(shot, cap);
    row.append(col);
  }
  if (!Z.screens.length) row.append(div('dim pad', 'reading screens…'));
  carousel(row, fg?.mon);
  const bar = div('nbar');
  for (const [label, op] of [['move', 'other'], ['swap', 'swap'], ['web + code', 'home'], ['min all', 'minall']]) {
    const b = el('button', 'nlink', label); b.onclick = () => { vibrate(10); send({ t: 'win', op, rid: newRid() }); }; bar.append(b);
  }
  bar.append(span('ztabs-sp'));
  LAYOUTS.forEach((L) => {
    const box = div('lay nlay');
    for (const [x, y, w, h] of L) {
      const cell = el('button', 'cell');
      Object.assign(cell.style, { left: x / 10 + '%', top: y / 10 + '%', width: w / 10 + '%', height: h / 10 + '%' });
      cell.onclick = () => { vibrate(10); toast(layName(L, [x, y, w, h])); send(L.length === 1 ? { t: 'win', op: 'maximize', rid: newRid() } : { t: 'win', op: 'place', rect: [x, y, w, h], rid: newRid() }); };
      box.append(cell);
    }
    bar.append(box);
  });
  wrap.append(row, bar);
  stage.append(wrap);

  ctx.append(head('switches'), switchGrid(), head('actions'), actionGrid(), head('workspaces'), wsSection(), head('desktops'), vdSection(), head('display mode'), modeBlock());
  if (Date.now() - (Z.thumbAt || 0) > 4000) dispThumbs();
}


/** The laptop brightness control, opened from the sun. Laptop only, never an external screen. */
function briSheet(m0, onChange) {
  const m = Z.screens.find((x) => x.dev === m0.dev) || m0; // the newest reading, not the one the page was drawn with
  appSheet('laptop brightness', (sh) => {
    const big = div('bbig');
    const bar = briBar(m, (v) => { big.textContent = v + '%'; onChange(); });
    big.textContent = Math.max(0, m.bri ?? 0) + '%';
    const row = div('zrow bpresets');
    for (const [label, v] of [['dim', 0], ['20', 20], ['40', 40], ['60', 60], ['80', 80], ['100', 100]]) {
      const b = el('button', 'chip', label);
      b.onclick = () => { vibrate(8); if (v === 0 && m.bri > 0) LS.set('briPrev', m.bri); setLevel(m, 'bri', v); bar._show(v); big.textContent = v + '%'; onChange(); };
      row.append(b);
    }
    sh.classList.add('bsheet');
    sh.append(big, bar, row);
  });
}
/** Laptop brightness: slide along the bar, or tap a mark. Laptop only, never an external screen. */
function briBar(m, onSet) {
  const row = div('dbri');
  const bar = div('dbar'); const fill = div('dfill'); const val = span('dval', '');
  const show = (v) => { fill.style.width = v + '%'; val.textContent = v + '%'; onSet?.(v); };
  row._show = show;
  show(Math.max(0, m.bri ?? 0));
  for (const t of [20, 60, 100]) { const k = el('button', 'dmark', ''); k.style.left = t + '%'; k.onclick = (e) => { e.stopPropagation(); vibrate(8); setLevel(m, 'bri', t); show(t); }; bar.append(k); }
  bar.prepend(fill);
  const at = (e) => { const r = bar.getBoundingClientRect(); return Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 100); };
  let on = false;
  bar.addEventListener('pointerdown', (e) => { if (e.target.classList.contains('dmark')) return; on = true; Z.drag = true; bar.setPointerCapture(e.pointerId); const v = at(e); setLevel(m, 'bri', v); show(v); });
  bar.addEventListener('pointermove', (e) => { if (!on) return; const v = at(e); if (v !== m.bri) { setLevel(m, 'bri', v); show(v); } });
  const end = () => { on = false; Z.drag = false; };
  bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
  row.append(span('dsun', '☀'), bar, val);
  return row;
}


/** Switches that stay on: a tile per setting, lit when on. */
function switchGrid() {
  const g = div('dgrid three');
  const st = Z.disp || {};
  const items = [['night', '☾', 'night', (on) => `night light ${on ? 'on' : 'off'}`], ['dark', '◐', 'dark', (on) => `dark mode ${on ? 'on' : 'off'}`],
    ['gray', '▧', 'gray', (on) => (on ? 'screens in grayscale' : 'colours back')], ['dnd', '⊘', 'quiet', (on) => (on ? 'do not disturb on' : 'notifications back on')],
    ['awake', 'zap', 'awake', (on) => (on ? 'pc stays awake' : 'pc can sleep again')]];
  if (st.hdr != null) items.push(['hdr', '✦', 'hdr', (on) => `laptop hdr ${on ? 'on' : 'off'}`]);
  for (const [op, glyph, label, msg] of items) {
    const b = el('button', 'dsw act' + (st[op] ? ' on' : ''));
    const ic = makeIcon(glyph, 14); ic.classList.add('dg');
    b.append(ic, span('', label), span('ddot', ''));
    b.onclick = () => { vibrate(8); b.classList.toggle('on'); dispCall({ op, on: !st[op] }, (d) => { Z.disp = d; toast(msg(d[op])); renderZone(); }); };
    g.append(b);
  }
  return g;
}

/** One-time actions. The two that blank or lock the PC need a second tap. */
function actionGrid() {
  const g = div('dgrid three');
  const act = (glyph, label, fn, confirm) => {
    const b = el('button', 'dsw act');
    const ic = makeIcon(glyph, 14); ic.classList.add('dg');
    b.append(ic, span('', label));
    b.onclick = () => {
      if (confirm && !b.classList.contains('arm')) { vibrate(8); b.classList.add('arm'); b.lastChild.textContent = 'sure?'; setTimeout(() => { b.classList.remove('arm'); b.lastChild.textContent = label; }, 3000); return; }
      vibrate(confirm ? 20 : 8); fn();
    };
    return b;
  };
  g.append(
    act('move', 'mouse', () => touchpad()),
    act('layers', 'wall', () => dispCall({ op: 'wallnext' }, (d) => toast(`wallpaper ${d.n}/${d.of} · ${d.name}`))),
    Z.screensOff ? act('sun', 'wake', () => { Z.screensOff = false; dispCall({ op: 'wake' }, () => { toast('screens waking'); renderZone(); }); })
      : act('monitor', 'blank', () => dispCall({ op: 'screensoff' }, () => { Z.screensOff = true; toast('screens off · move the mouse or tap wake'); renderZone(); }), true),
    act('lock', 'lock', () => dispCall({ op: 'lock' }, () => toast('pc locked')), true),
    act('sliders', 'scale', () => dispCall({ op: 'scale' }, () => toast('display settings opened on the pc'))));
  return g;
}

/** Win+P as one bar, plus the laptop's resolution and refresh rate. */
function modeBlock() {
  const box = div('dmode');
  const topo = (Z.disp || {}).topo;
  const other = Z.screens.find((m) => !m.laptop);
  const seg = div('dseg');
  for (const [mode, label, t, full] of [['laptop', 'laptop', 1, 'laptop only'], ['duplicate', 'dup', 2, 'duplicate'], ['extend', 'extend', 4, 'extend'], ['other', other ? screenName(other) : 'other', 8, (other ? screenName(other) : 'other') + ' only']]) {
    const b = el('button', topo === t ? 'on' : '', label);
    b.onclick = () => {
      if (topo === t) return;
      const blanks = mode === 'laptop' || mode === 'other';
      if (blanks && !b.classList.contains('arm')) { vibrate(8); b.classList.add('arm'); b.textContent = 'sure?'; setTimeout(() => { b.classList.remove('arm'); b.textContent = label; }, 3000); return; }
      vibrate(15);
      dispCall({ op: 'project', mode }, () => { toast(full + ' · screens are switching'); setTimeout(() => { send({ t: 'screens', rid: newRid() }, true); dispThumbs(); }, 3500); });
    };
    seg.append(b);
  }
  const fmt = (d) => { const [r, hz] = d.cur.split('@'); return `${r.split('x')[1]}p · ${hz} Hz`; };
  const lm = el('button', 'dsw act wide', Z.lapMode ? fmt(Z.lapMode) : 'laptop resolution');
  lm.onclick = () => dispCall({ op: 'modes' }, (d) => { Z.lapMode = d; modeSheet(d); });
  if (!Z.lapMode) dispCall({ op: 'modes' }, (d) => { Z.lapMode = d; lm.textContent = fmt(d); });
  box.append(seg, lm);
  return box;
}

// ------------------------------------------------------------------ apps (start menu)
let appsRid = 0;
const appsWait = new Map();
function appsCall(msg, cb, onErr) {
  const rid = 'ap' + (++appsRid);
  appsWait.set(rid, { cb, onErr });
  if (!send({ t: 'apps', rid, ...msg })) appsWait.delete(rid);
}
function appsLoad(fresh, done) {
  const A = Z.apps; A.busy = true; A.err = '';
  appsCall({ op: 'list', fresh }, (d) => { Object.assign(A, { busy: false, list: d.apps, layout: d.layout, recent: d.recent }); appsDraw(); done?.(d.apps.length); },
    (msg) => { A.busy = false; A.err = /unknown/i.test(msg) ? 'restart Phone Deck on the PC to see apps' : msg; appsDraw(); done?.(0, msg); });
}
function zApps(stage, ctx) {
  if (!Z.apps) Z.apps = { list: null, layout: [], recent: [], q: '', busy: false, err: '' };
  const A = Z.apps;
  if (!A.list && !A.busy && !A.err) appsLoad();
  if (!Z.appsEl || !stage.contains(Z.appsEl)) {
    const box = div('apps');
    const q = el('input', 'asearch'); q.type = 'search'; q.placeholder = 'search apps'; q.value = A.q; q.autocomplete = 'off';
    q.oninput = () => { A.q = q.value; appsDraw(); };
    box.append(q, div('alist'));
    Z.appsEl = box; stage.append(box); appsDraw(true);
  }
  // right panel: what's open now (tap = bring to front), and refresh
  const re = el('button', 'chip' + (A.refreshing ? ' spin' : '')); re.append(iconSvg('refresh', 15)); re.ariaLabel = 'refresh apps';
  re.onclick = () => {
    if (A.refreshing) return;
    vibrate(8); A.refreshing = true; re.classList.add('spin'); const t0 = Date.now();
    appsLoad(true, (n, err) => setTimeout(() => { A.refreshing = false; renderZone(); toast(err ? 'refresh failed · ' + err : `apps updated · ${n}`, !!err); }, Math.max(0, 500 - (Date.now() - t0))));
  };
  ctx.append(head('running', re));
  const col = div('slist');
  const seen = new Set();
  for (const w of Z.windows) {
    const name = w.app.toLowerCase() === 'applicationframehost' ? w.title : w.app;
    if (seen.has(name)) continue; seen.add(name);
    const b = el('button', 'sitem' + (w.fg ? ' fg' : ''), name);
    b.style.setProperty('--accent', appColor(w.app));
    b.onclick = () => { vibrate(8); send({ t: 'win', op: 'focus', hwnd: w.hwnd, rid: newRid() }); };
    col.append(b);
  }
  ctx.append(col);
}
/** Start: the apps panel grows out of the bottom-left corner, over whatever page is open. */
function startOpen() {
  if (Z.startOpen) return;
  const bg = div('startbg'); const panel = div('startpanel'); const main = div('start-main'); const side = div('start-side');
  // `side` (running apps) is drawn but not shown
  panel.append(main); bg.append(panel); document.body.append(bg);
  bg.onclick = (e) => { if (e.target === bg) startClose(); };
  // a short tap on an app launches it: close Start then (a long press opens its menu and keeps Start open)
  main.addEventListener('click', (e) => { if (e.target.closest('.atile') && !document.querySelector('.afold-bg')) setTimeout(startClose, 120); });
  Z.startOpen = { bg, main, side };
  // bottom row, like Windows Start: this app's own settings and other views
  const foot = div('start-foot');
  const fb = (icon, label, fn) => { const b = el('button', 'sf-b'); b.append(iconSvg(icon, 15), span('', label)); b.onclick = () => { vibrate(8); startClose(); fn(); }; foot.append(b); };
  if (Z.update) { const u = el('button', 'sf-b sf-upd'); u.append(iconSvg('download', 15), span('', `update app · ${Z.update.name}`)); u.onclick = () => { vibrate(10); startClose(); appUpdateNow(); }; foot.append(u); }
  fb('sliders', 'settings', () => setZone('settings'));
  // the old button-grid screens: only with "classic deck" switched on in settings
  if (LS.get('classicDeck', false)) {
    fb('layers', 'deck', () => hideZones('deck'));
    fb('grid', 'live tiles', () => hideZones('tiles'));
    fb('zap', 'macros', () => hideZones('macros'));
    fb('switch', 'profiles', () => hideZones('profiles'));
  }
  if (native?.setOrientation) fb('phone', LS.get('zLand', true) ? 'rotate' : 'landscape', () => { LS.set('zLand', !LS.get('zLand', true)); lockOrientation(); });
  foot.append(span('sf-v', state.version ? 'v' + state.version : ''));
  main.append(foot);
  zApps(main, side); renderRail(); watch();
  setTimeout(() => { if (!matchMedia('(pointer: coarse)').matches) main.querySelector('.asearch')?.focus(); }, 50);
}
/** Follow the PC: when the app in front on the PC changes, open the page made for it.
 *  A page picked by hand wins for 30 s; never while typing, a box is open or Start is open. */
const VIDEO_SITE = /YouTube|Netflix|Prime Video|Hotstar|JioCinema|Disney\+|Twitch|Vimeo|SonyLIV|Zee5/i;
const AUTO_RULES = [
  // [page, tab setter, test on (app, title)]
  ['focus', () => LS.set('focusTab', 'meeting'), (a, t) => /^(teams|ms-teams|zoom|webex|skype)$/.test(a) || (/^(chrome|msedge|firefox|brave|opera)$/.test(a) && /^Meet - |Google Meet|meet\.google\.com|Zoom Meeting|Zoom Workplace|Microsoft Teams|Webex/i.test(t))],
  ['media', () => { const t = Z.spotify.now?.playing ? 'now' : 'lib'; Z.spotify.mediaTab = t; LS.set('mediaTab', t); }, (a) => a === 'spotify'], // playing: now playing, else the library
  ['media', () => { Z.spotify.mediaTab = 'obs'; LS.set('mediaTab', 'obs'); }, (a) => a === 'obs64' || a === 'obs32'],
  ['web', () => { Z.webRemote = true; }, (a, t) => /^(chrome|msedge|firefox|brave|opera|vivaldi|arc)$/.test(a) && VIDEO_SITE.test(t)], // a video playing: the remote
  ['web', () => { Z.webRemote = false; }, (a) => /^(chrome|msedge|firefox|brave|opera|vivaldi|arc)$/.test(a)],
  ['games', () => gameStart(), (a, t, f) => !!f.game],
  ['files', null, (a) => a === 'explorer'],
  ['docker', null, (a) => /^docker desktop$|^docker$/.test(a)],
  ['sys', null, (a) => /^(taskmgr|resmon|perfmon)$/.test(a)],
  ['quick', () => LS.set('qTab', 'settings'), (a) => a === 'systemsettings'],
];
let autoTimer = null;
function zAutoZone(f) {
  if (!LS.get('followPc', true) || !zonesActive()) return;
  const a = String(f.app || '').toLowerCase().replace(/\.exe$/, ''); const t = String(f.title || '');
  // Windows Start opened on the PC: open Start here too; close it again when the PC's Start closes (if it opened that way)
  // newer Windows 11 runs Start (and its search) in SearchHost
  if (a === 'startmenuexperiencehost' || a === 'searchhost') { if (!Z.startOpen && !Z.typing && !document.querySelector('.afold-bg, dialog[open]')) { startOpen(); Z.startAuto = true; } return; }
  if (Z.startAuto) { Z.startAuto = false; if (Z.startOpen) startClose(); }
  if (!f.game && Z.gaming) gameEnd(); // left the game: put things back
  const rule = AUTO_RULES.find(([, , test]) => test(a, t, f));
  if (!rule) { if (!/^(searchhost|shellexperiencehost|startmenuexperiencehost|lockapp)$/.test(a)) Z.autoLast = null; return; } // other apps: stay where you are
  const [zone, tab] = rule;
  // the PC also reports title changes (a Meet tab in Chrome): act only when the right page changes
  // File Explorer: follow the folder too, even when the files page is already open
  const dir = zone === 'files' && f.path ? f.path : '';
  const k = zone + (tab ? String(tab) : '') + dir; if (k === Z.autoLast) return; Z.autoLast = k;
  if (!zonesShown().includes(zone)) return;
  clearTimeout(autoTimer);
  autoTimer = setTimeout(() => {
    if (Date.now() - (Z.manualAt || 0) < 30000 || Z.typing || Z.startOpen || document.querySelector('.afold-bg, dialog[open]')) return;
    tab?.();
    if (dir && FS().path !== dir) { const F = FS(); F.back.push(F.path); F.path = dir; LS.set('fsPath', dir); Z.fsScroll = 0; Z.fsFind = ''; fsLoad(dir); }
    if (Z.zone !== zone) setZone(zone); else renderZone();
  }, 600);
}

// ------------------------------------------------------------------ things happening on the pc (src/watch.js)
/** A game came to the front: quiet mode on and this phone dims; leaving puts both back. */
function gameStart() { if (Z.gaming) return; Z.gaming = true; gameQuiet(true); document.body.classList.add('pc-gaming'); toast('game on · quiet mode on'); }
function gameEnd() { Z.gaming = false; document.body.classList.remove('pc-gaming'); gameQuiet(false); if (Z.zone === 'games') renderZone(); }
const fmtDur = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? s + ' s' : Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's'; };
function pcEvent(m) {
  const follow = LS.get('followPc', true);
  if (m.ev === 'meet') {
    Z.meetLive = m.on ? m : null;
    // the mic or camera came on: open the meeting console (even if the call window isn't in front)
    if (m.on && follow && zonesActive() && !Z.typing && !document.querySelector('.afold-bg')) { LS.set('focusTab', 'meeting'); if (Z.zone !== 'focus') setZone('focus'); else renderZone(); toast(`${m.cam ? 'camera' : 'mic'} on · ${m.apps.join(', ')}`); }
  }
  if (m.ev === 'share') { Z.share = m.on ? m : null; shareBar(); if (m.on) vibrate([30, 60, 30]); }
  if (m.ev === 'jobs') {
    Z.jobs = m.list || []; jobsChip();
    if (m.done) { vibrate([200, 100, 200]); toast(`${m.done.name}${m.done.dir ? ' · ' + m.done.dir : ''} finished · ${fmtDur(m.done.ms)}`); }
  }
  if (m.ev === 'dl') dlCard(m);
}
/** A red strip across the top while the screen is shared, with a stop button. */
function shareBar() {
  let b = document.querySelector('.pc-share');
  if (!Z.share) { b?.remove(); return; }
  if (!b) {
    b = div('pc-share'); b.append(iconSvg('share', 16), span('', "you're sharing your screen"));
    const stop = el('button', 'pc-share-x', 'stop sharing');
    stop.onclick = () => { vibrate(15); stop.textContent = '…'; dispCall({ op: 'sharestop' }, () => setTimeout(() => { if (Z.share) stop.textContent = 'stop sharing'; }, 4000), ); };
    b.append(stop); document.body.append(b);
  }
}
/** A small pill at the top while installs / builds run on the pc. */
function jobsChip() {
  let c = document.querySelector('.pc-jobs');
  if (!Z.jobs?.length) { c?.remove(); clearInterval(Z.jobsTick); return; }
  if (!c) { c = div('pc-jobs'); document.body.append(c); }
  const paint = () => { const j = Z.jobs[0]; if (!j) return; c.textContent = `⟳ ${j.name}${j.dir ? ' · ' + j.dir : ''} · ${fmtDur(Date.now() - j.start)}${Z.jobs.length > 1 ? ' +' + (Z.jobs.length - 1) : ''}`; };
  paint(); clearInterval(Z.jobsTick); Z.jobsTick = setInterval(paint, 1000);
}
/** A finished download: open it, show it in its folder, or bring it to this phone. */
function dlCard(m) {
  document.querySelector('.pc-dl')?.remove();
  const c = div('pc-dl'); const t = div('pc-dl-t'); t.append(iconSvg('download', 16), span('pc-dl-n', m.name), span('dim small', fmtSize(m.size)));
  const row = div('pc-dl-b');
  const btn = (label, fn) => { const b = el('button', 'fbtn', label); b.onclick = () => { vibrate(8); c.remove(); fn(); }; row.append(b); };
  btn('open', () => dispCall({ op: 'fsopen', path: m.path }, () => toast('opened on the pc')));
  btn('show in folder', () => dispCall({ op: 'fsexplore', path: m.path }));
  btn('to phone', () => fsDownload(m.path));
  const x = el('button', 'pc-dl-x', '✕'); x.onclick = () => c.remove();
  c.append(t, row, x); document.body.append(c); vibrate(20);
  setTimeout(() => c.remove(), 15000);
}
const fmtSize = (b) => (b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
/** After (re)connecting: what's already going on. */
function pcSync() { dispCall({ op: 'pcnow' }, (d) => { Z.meetLive = d.meet.on ? d.meet : null; Z.share = d.share.on ? d.share : null; Z.jobs = d.jobs; shareBar(); jobsChip(); }); }

// ------------------------------------------------------------------ games: the library, what's playing, game tools (src/games.js)
const fmtPlay = (s) => (s >= 3600 ? Math.floor(s / 3600) + 'h ' : '') + Math.max(s < 60 ? 0 : 1, Math.floor((s % 3600) / 60)) + 'm';
function gamesLoad(fresh) { dispCall({ op: 'gameslist', fresh }, (d) => { Z.games = d; if (zonesActive() && Z.zone === 'games' && !Z.typing && !document.querySelector('.afold-bg')) renderZone(); }); }
function gamesPoll() {
  dispCall({ op: 'gamesstate', playing: !!Z.gaming }, (d) => {
    if (Z.gst?.stamp && d.stamp !== Z.gst.stamp) gamesLoad(); // the list itself changed on the pc
    const runWas = JSON.stringify(Z.gst?.running); const micWas = Z.gMic; Z.gst = d; if (typeof d.muted === 'boolean') Z.gMic = d.muted; // the pc's real mic state
    if (!zonesActive() || Z.zone !== 'games') return;
    if ((runWas !== JSON.stringify(d.running) || micWas !== Z.gMic) && !Z.typing && !document.querySelector('.afold-bg')) renderZone(); else gamesSide();
  });
}
setInterval(() => { if (zonesActive() && Z.zone === 'games' && !document.hidden) gamesPoll(); }, 5000);
const gameCover = (g) => {
  const box = div('gcov'); box.dataset.letter = g.name.replace(/^(the|a)\s+/i, '').slice(0, 1).toUpperCase();
  const src = g.cover ? `/api/cover?id=${encodeURIComponent(g.id)}&k=${Z.games.key}` : g.coverUrl;
  if (!src && g.icon) { const im = el('img', 'gcov-ic'); im.src = g.icon; box.append(im); return box; } // only the app's icon (Google Play Games and the like)
  if (src) { const im = el('img'); im.loading = 'lazy'; im.alt = ''; im.src = src; const next = [g.coverUrl, g.heroUrl].filter((u) => u && u !== src); im.onerror = () => { const u = next.shift(); if (u) im.src = u; else if (g.icon && im.src !== g.icon) { im.src = g.icon; im.className = 'gcov-ic'; } else im.remove(); }; /* portrait art, else the wide banner cropped, else the letter */ box.append(im); }
  return box;
};
const heroBg = (card, g) => { const u = g.hero && Z.games ? `/api/cover?id=${encodeURIComponent(g.id)}&k=${Z.games.key}&kind=hero` : g.heroUrl; if (u) card.style.backgroundImage = `linear-gradient(90deg, #0B0E0Cee 35%, #0B0E0C88), url("${u}")`; };
/** Buttons that open the game stores installed on the pc. */
function launcherRow() {
  const row = div('gx-stores');
  for (const l of Z.games?.launchers || []) {
    const n = l.name || l; const b = el('button', 'chip gx-store');
    if (l.icon) { const im = el('img'); im.src = l.icon; im.alt = ''; b.append(im); }
    b.append(span('', n)); b.onclick = () => { vibrate(8); dispCall({ op: 'gamelauncher', name: n }, () => toast('opening ' + n + ' on the pc')); }; row.append(b);
  }
  return row;
}
/** No games installed: say so plainly and offer the stores. */
function gamesEmpty() {
  const box = div('gx-empty'); const ic = div('gx-empty-i'); ic.append(iconSvg('box', 34));
  box.append(ic, div('gx-empty-t', 'no games installed on this pc'), div('dim small', (Z.games?.launchers?.length ? 'install one from a store and it shows up here by itself:' : 'games from steam, epic, xbox, gog, ea, battle.net and riot show up here once installed.')), launcherRow());
  return box;
}
function gamePlay(g) { vibrate(12); toast('starting ' + g.name); dispCall({ op: 'gameplay', id: g.id }, () => setTimeout(gamesPoll, 4000)); }
function gameCloseAsk(g) {
  dockerConfirm(`close ${g.name}?`, g.name, 'unsaved progress in the game is lost.', 'close game', () => dispCall({ op: 'gameclose', id: g.id }, () => { toast(g.name + ' closed'); setTimeout(gamesPoll, 1500); }), 'x');
}
/** Game mode: pick which open apps to close (nothing closes without this), then quiet mode on. */
function gameModeSheet() {
  const keep = /^(explorer|phone deck|phonedeck|textinputhost|shellexperiencehost|applicationframehost|steam|steamwebhelper|epicgameslauncher|xboxpcapp|galaxyclient|eadesktop|battle\.net|riotclientux)$/i;
  const wins = (Z.windows || []).filter((w) => w.app && !keep.test(w.app) && !(Z.gaming && w.app === state.focus?.app));
  appSheet('game mode', (sh, close) => {
    sh.append(div('dim small', wins.length ? 'close these apps to free up the pc? tick the ones to close. unsaved work in them may ask first.' : 'no other apps are open.'));
    const pick = new Set(wins.map((w) => w.hwnd));
    const list = div('gm-list');
    for (const w of wins) {
      const r = el('button', 'gm-row on'); r.append(span('gm-c', '✓'), span('gm-a', w.app), span('gm-t dim', w.title || ''));
      r.onclick = () => { vibrate(5); pick.has(w.hwnd) ? pick.delete(w.hwnd) : pick.add(w.hwnd); r.classList.toggle('on'); r.firstChild.textContent = pick.has(w.hwnd) ? '✓' : ''; go.lastChild.textContent = label(); };
      list.append(r);
    }
    const label = () => (pick.size ? `close ${pick.size} & go` : 'just quiet mode');
    const row = div('fconf-b'); const no = el('button', 'fconf-no', 'cancel'); no.onclick = close;
    const go = el('button', 'fconf-yes gm-go'); go.append(iconSvg('zap', 15), span('', label()));
    go.onclick = () => { vibrate(15); close(); for (const h of pick) send({ t: 'win', op: 'close', hwnd: h, rid: newRid() }); gameQuiet(true); toast(pick.size ? `closing ${pick.size} apps · quiet mode on` : 'quiet mode on'); };
    row.append(no, go); sh.append(list, row);
  });
}
/** Quiet mode: do not disturb on, night light off; off puts both back. */
function gameQuiet(on) {
  dispCall({ op: 'state' }, (d) => {
    if (on) { if (!Z.quietWas) Z.quietWas = { dnd: !!d.dnd, night: !!d.night }; if (!d.dnd) dispCall({ op: 'dnd', on: true }); if (d.night) dispCall({ op: 'night', on: false }); }
    else if (Z.quietWas) { if (!Z.quietWas.dnd) dispCall({ op: 'dnd', on: false }); if (Z.quietWas.night) dispCall({ op: 'night', on: true }); Z.quietWas = null; }
    if (Z.zone === 'games') renderZone();
  });
}
/** The side panel: play time today, controllers, Steam downloads. Updated in place every poll. */
function gamesSide() {
  const box = document.querySelector('.gside'); if (!box) return; box.innerHTML = '';
  const S = Z.gst || {}; const G = Z.games?.games || [];
  const card = (icon, title) => { const c = div('scard gs'); const h = div('gs-h'); h.append(iconSvg(icon, 15), span('', title)); c.append(h); box.append(c); return c; };
  const today = Object.entries(S.today || Z.games?.today || {}).sort((a, b) => b[1] - a[1]);
  const t = card('clock', 'today');
  if (!today.length) t.append(div('dim small', 'nothing yet'));
  else { t.append(div('gs-big', fmtPlay(today.reduce((a, [, s]) => a + s, 0)))); for (const [id, s] of today.slice(0, 3)) t.append(div('gs-r', (G.find((g) => g.id === id)?.name || id) + ' · ' + fmtPlay(s))); }
  const p = card('battery', 'controller');
  if (!S.pads?.length) p.append(div('dim small', 'none connected'));
  for (const c of S.pads || []) {
    const r = div('gs-r'); const wired = c.type === 1;
    const bar = div('gs-bat'); for (let i = 0; i < 3; i++) bar.append(div(i < c.level ? 'on' : ''));
    r.append(span('', `#${c.n} `), wired ? span('dim', 'wired') : bar, wired ? '' : span('dim', ['empty', 'low', 'half', 'full'][c.level] || ''));
    if (!wired && c.level <= 1) r.classList.add('low'); p.append(r);
  }
  if (Z.games?.launchers?.length && G.length) card('grid', 'stores').append(launcherRow());
  if (S.downloads?.length) {
    const d = card('download', 'steam downloads');
    for (const x of S.downloads) { const pc = Math.floor(100 * x.done / x.total); const r = div('gs-r', `${x.name} · ${pc}%`); const b = div('gs-prog'); b.append(div('', '')); b.firstChild.style.width = pc + '%'; d.append(r, b); }
  }
}
/** Live numbers while playing: GPU temperature and load, CPU, RAM. */
function gameStats(box) {
  const tile = (k, label) => { const b = div('gtile'); b.append(span('gt-v', '–'), span('gt-l', label)); b.dataset.k = k; box.append(b); };
  tile('gtemp', 'gpu °c'); tile('guse', 'gpu'); tile('cpu', 'cpu'); tile('ram', 'ram');
  const paint = () => {
    const s = Z.stats[Z.stats.length - 1]; if (!s) return;
    const v = { gtemp: s.gpu ? Math.round(s.gpu.temp) : '–', guse: s.gpu ? s.gpu.use + '%' : '–', cpu: Math.round(s.cpu) + '%', ram: Math.round(100 * s.ram / s.ramTotal) + '%' };
    for (const b of box.querySelectorAll('.gtile')) { b.firstChild.textContent = v[b.dataset.k]; if (b.dataset.k === 'gtemp') b.classList.toggle('hot', s.gpu?.temp >= 80); }
  };
  paint(); clearInterval(Z.gameTick); Z.gameTick = setInterval(() => { if (!box.isConnected) return clearInterval(Z.gameTick); paint(); }, 1000);
}
function zGames(stage, ctx) {
  if (!Z.games) { gamesLoad(); gamesPoll(); stage.append(div('dim pad', 'looking for games…')); return; }
  if (!Z.gst) gamesPoll();
  const G = Z.games.games; const run = Z.gst?.running || []; const favs = LS.get('gameFavs', []);
  const page = div('gpage');
  // now playing (a game from the library running, or any game/full-screen app in front) — else "continue"
  const now = G.filter((g) => run.includes(g.id)).sort((a, b) => b.last - a.last)[0] || (Z.gaming ? { name: (state.focus?.title || 'game'), id: '' } : null);
  const last = G.filter((g) => g.last).sort((a, b) => b.last - a.last)[0];
  if (now) {
    const card = div('gnow'); heroBg(card, now); if (now.id) card.append(gameCover(now));
    const body = div('gnow-b');
    const h = div('gnow-h'); h.append(span('gnow-tag', '● playing'), span('gnow-n', now.name)); body.append(h);
    const stats = div('gtiles'); gameStats(stats); body.append(stats);
    const tools = div('gtools');
    const tool = (icon, label, on, fn) => { const b = el('button', 'gtool' + (on ? ' on' : '') + (label === 'mic muted' ? ' muted' : '')); b.append(iconSvg(icon, 18), span('', label)); b.onclick = () => { vibrate(10); fn(b); }; tools.append(b); };
    tool('moon', 'quiet', !!Z.quietWas, () => gameQuiet(!Z.quietWas));
    tool('camera', 'screenshot', false, () => dispCall({ op: 'gamesnap' }, () => toast('screenshot saved · Pictures › Screenshots')));
    tool('video', 'last 30 s', false, () => dispCall({ op: 'gameclip' }, (d) => {
      if (d.ok) return toast('saved the last 30 s · Videos › Captures');
      appSheet('record the last 30 s', (sh, close) => {
        sh.append(div('dim small', 'windows only keeps the last 30 seconds when game bar\'s "record what happened" is on. it\'s off on this pc. turn it on once in windows settings › gaming › captures, then this button works.'));
        const row = div('fconf-b'); const no = el('button', 'fconf-no', 'not now'); no.onclick = close;
        const go = el('button', 'fconf-yes calm', 'open that setting on the pc'); go.onclick = () => { vibrate(10); close(); dispCall({ op: 'gameclip', setup: true }, () => toast('opened on the pc · turn on "record what happened"')); };
        row.append(no, go); sh.append(row);
      });
    }));
    tool(Z.gMic ? 'micoff' : 'mic', Z.gMic ? 'mic muted' : 'mic on', false, () => dispCall({ op: 'focusmic', muted: !Z.gMic }, (d) => { Z.gMic = d.muted; toast(d.muted ? 'mic muted' : 'mic on'); renderZone(); }));
    tool('sun', 'dim phone', document.body.classList.contains('pc-gaming'), () => { document.body.classList.toggle('pc-gaming'); renderZone(); });
    if (now.id) tool('x', 'close game', false, () => gameCloseAsk(now));
    body.append(tools); card.append(body); page.append(card);
    if (Z.gMic === undefined) dispCall({ op: 'focusstate' }, (d) => { if (Z.gMic === undefined) { Z.gMic = !!d.muted; if (Z.zone === 'games') renderZone(); } });
  } else if (last) {
    const card = div('gnow gcont'); heroBg(card, last); card.append(gameCover(last));
    const body = div('gnow-b'); const h = div('gnow-h'); h.append(span('gnow-tag dim', 'continue'), span('gnow-n', last.name)); body.append(h);
    const play = el('button', 'gplay'); play.append(iconSvg('play', 20), span('', 'play')); play.onclick = () => gamePlay(last);
    body.append(play); card.append(body); page.append(card);
  }
  // search, tabs, game mode
  const bar = div('gxbar');
  const q = el('input', 'asearch gq'); q.placeholder = `search ${G.length} games`; q.value = Z.gQ || ''; q.enterKeyHint = 'search'; q.autocapitalize = 'off';
  q.onfocus = () => { Z.typing = true; }; q.onblur = () => { setTimeout(() => { Z.typing = false; }, 300); };
  q.oninput = () => { Z.gQ = q.value; fill(); };
  bar.append(q);
  const tab = LS.get('gTab', 'all');
  for (const t of ['all', 'recent', 'favourites', ...(Z.games.library?.length ? ['library'] : [])]) { const b = el('button', 'chip' + (t === tab ? ' on' : ''), t); b.onclick = () => { vibrate(6); LS.set('gTab', t); renderZone(); }; bar.append(b); }
  const gm = el('button', 'chip gm'); gm.append(iconSvg('zap', 14), span('', 'game mode')); gm.onclick = () => { vibrate(8); gameModeSheet(); }; bar.append(gm);
  page.append(bar);
  const grid = div('ggrid'); page.append(grid);
  function fill() {
    grid.innerHTML = '';
    const ql = (Z.gQ || '').toLowerCase();
    let list = G.filter((g) => !ql || g.name.toLowerCase().includes(ql));
    if (tab === 'recent') list = list.filter((g) => g.last).sort((a, b) => b.last - a.last).slice(0, 12);
    else if (tab === 'favourites') list = list.filter((g) => favs.includes(g.id));
    else list = list.sort((a, b) => (favs.includes(b.id) - favs.includes(a.id)) || a.name.localeCompare(b.name));
    if (tab === 'library') { // owned on Steam / Epic, not installed: tap to install (the store asks on the pc first)
      const own = (Z.games.library || []).filter((g) => !ql || g.name.toLowerCase().includes(ql));
      const stores = [...new Set(own.map((g) => g.src))].join(' + ') || 'store';
      grid.append(div('dim small gx-none', `${own.length} more in your ${stores} library · not installed · tap one to install it`));
      for (const g of own) {
        const t = el('button', 'gcard own'); t.append(gameCover(g), span('gc-n', g.name), span('gc-s', 'install · ' + g.src));
        t.onclick = () => { vibrate(8); dockerConfirm(`install ${g.name}?`, g.name, `${g.src} opens its install window on the pc. nothing downloads until you confirm there.`, 'open ' + g.src, () => dispCall({ op: 'gameinstall', id: g.id }, () => toast(`${g.src} is opening the install window`)), 'download'); };
        grid.append(t);
      }
      return;
    }
    if (!G.length) { grid.append(gamesEmpty()); return; }
    if (!list.length) grid.append(div('dim pad gx-none', tab === 'favourites' && !ql ? 'tap ☆ on a game to add it here' : tab === 'recent' && !ql ? 'games you play show up here' : 'nothing matches'));
    for (const g of list) {
      const t = el('button', 'gcard' + (run.includes(g.id) ? ' run' : '')); t.append(gameCover(g), span('gc-n', g.name), span('gc-s', g.src));
      const fav = el('span', 'gc-fav' + (favs.includes(g.id) ? ' on' : ''), favs.includes(g.id) ? '★' : '☆');
      fav.onclick = (e) => { e.stopPropagation(); vibrate(6); const f = LS.get('gameFavs', []); LS.set('gameFavs', f.includes(g.id) ? f.filter((x) => x !== g.id) : [...f, g.id]); renderZone(); };
      t.append(fav);
      let held = 0; let timer;
      t.addEventListener('pointerdown', () => { held = 0; timer = setTimeout(() => { held = 1; vibrate(25); run.includes(g.id) ? gameCloseAsk(g) : toast(g.name + ' is not running'); }, 550); });
      for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) t.addEventListener(ev, () => clearTimeout(timer));
      t.oncontextmenu = (e) => e.preventDefault();
      t.onclick = () => { if (held) return; run.includes(g.id) ? toast(g.name + ' is running · hold to close') : gamePlay(g); };
      grid.append(t);
    }
  }
  fill();
  const wrap = div('gwrap'); wrap.append(page); stage.append(wrap);
  ctx.append(div('gside')); gamesSide(); // played today, controller, stores, downloads: in the side panel like the other pages
}

/** This app's own settings, in the same style as the other pages (opens from Start). */
function zSettings(stage) {
  const page = div('spage');
  const card = (icon, title, cls = '') => { const c = div('qcard scard ' + cls); const h = div('qc-h'); h.append(iconSvg(icon, 18), span('qc-n', title)); c.append(h); page.append(c); return c; };
  const row = (label, sub, right) => { const r = div('srow'); const t = div('srow-t'); t.append(span('', label)); if (sub) t.append(span('dim small', sub)); r.append(t); if (right) r.append(right); return r; };

  // PCs: this one, others this phone knows, pair another
  const pcs = card('monitor', 'pcs');
  const cur = row(hostName().toUpperCase(), state.connected ? `● connected${state.latency != null ? ' · ' + state.latency + ' ms' : ''} · ${location.host}` : '○ reconnecting…', span('spill on', 'this pc'));
  cur.querySelector('.dim').className = 'small ' + (state.connected ? 'c-green' : 'c-amber');
  pcs.append(cur);
  if (native) {
    let others = [];
    try { others = JSON.parse(native.recent()).filter((u) => new URL(u).host !== location.host); } catch { /* none */ }
    for (const u of others) {
      const b = el('button', 'fbtn', 'use'); b.onclick = () => { vibrate(8); native.connect(u); };
      const r = row(new URL(u).hostname, '○ checking…', b); pcs.append(r);
      const st = r.querySelector('.dim');
      hello(new URL(u).host, 1500).then((j) => { r.querySelector('.srow-t span').textContent = j.host.toUpperCase(); st.className = 'small c-green'; st.textContent = '● online · ' + new URL(u).host; }).catch(() => { st.textContent = '○ offline · ' + new URL(u).host; });
    }
    const add = el('button', 'fbtn'); add.append(iconSvg('plus', 14), span('', 'pair another pc')); add.onclick = () => native.changePc();
    pcs.append(add);
  }

  // this phone: on/off tiles like the quick page
  const ph = card('phone', 'this phone');
  const tiles = div('qtiles stiles');
  const tile = (icon, label, sub, on, fn) => { const t = el('button', 'qt' + (on ? ' on' : '')); t.append(iconSvg(icon, 18), span('qt-l', label), span('qt-s dim', sub)); t.onclick = () => { vibrate(8); fn(); renderZone(); }; tiles.append(t); };
  tile('zap', 'haptics', state.prefs.haptics ? 'on' : 'off', state.prefs.haptics, () => { setPref('haptics', !state.prefs.haptics); applyPrefs(); });
  tile('sun', 'keep screen awake', state.prefs.wakeLock ? 'on' : 'off', state.prefs.wakeLock, () => { setPref('wakeLock', !state.prefs.wakeLock); state.prefs.wakeLock ? requestWakeLock() : releaseWakeLock(); });
  if (native?.setOrientation) tile('phone', 'always landscape', LS.get('zLand', true) ? 'on' : 'turns with phone', LS.get('zLand', true), () => { LS.set('zLand', !LS.get('zLand', true)); lockOrientation(); });
  tile('switch', 'follow the pc', LS.get('followPc', true) ? 'page follows the app in front' : 'off', LS.get('followPc', true), () => LS.set('followPc', !LS.get('followPc', true)));
  tile('layers', 'classic deck', LS.get('classicDeck', false) ? 'shown in start' : 'hidden', LS.get('classicDeck', false), () => LS.set('classicDeck', !LS.get('classicDeck', false)));
  ph.append(tiles);

  // project on pc: the folder "open project" uses, and which terminal
  const pr = card('code', 'project on pc');
  const inp = el('input', 'sinput'); inp.placeholder = 'Y:\\code\\my-app'; inp.value = state.settings.projectDir || ''; inp.autocapitalize = 'off'; inp.spellcheck = false;
  const saveProj = (patch) => { state.settings = { ...state.settings, ...patch }; if (send({ t: 'saveSettings', settings: patch })) toast('saved'); };
  inp.onchange = () => saveProj({ projectDir: inp.value.trim() });
  pr.append(row('folder', '', inp));
  const seg = div('wseg sseg');
  for (const [id, label] of [['auto', 'auto'], ['wt', 'windows terminal'], ['cmd', 'command prompt']]) {
    const b = el('button', 'wsegb' + ((state.settings.terminal || 'auto') === id ? ' on' : ''), label);
    b.onclick = () => { vibrate(6); saveProj({ terminal: id }); renderZone(); }; seg.append(b);
  }
  pr.append(row('terminal', '', seg));

  // integrations + about + unpair
  const more = card('star', 'more');
  const obs = el('button', 'fbtn', 'open →'); obs.onclick = () => openObsTab();
  more.append(row('obs studio', 'scenes, recording and streaming on the media page', obs));
  if (Z.update) { const u = el('button', 'fbtn sf-upd'); u.append(iconSvg('download', 14), span('', 'update')); u.onclick = () => appUpdateNow(); more.append(row('app update ' + Z.update.name, 'ready on the pc', u)); }
  more.append(row('version', `app ${native?.version?.() || '—'} · pc v${state.version || '?'}`, null));
  const un = el('button', 'fbtn sdanger'); un.append(iconSvg('logout', 14), span('', 'unpair'));
  un.onclick = () => appSheet('', (sh, close) => {
    sh.classList.add('fconf'); sh.querySelector('.alabel')?.remove();
    const ic = div('fconf-i'); ic.append(iconSvg('logout', 26));
    sh.append(ic, div('fconf-t', 'Unpair this phone?'), div('fconf-m', 'It stops controlling ' + hostName().toUpperCase() + '. To use it again you pair with a new PIN.'));
    const b = div('fconf-b'); const no = el('button', 'fconf-no', 'cancel'); no.onclick = close;
    const yes = el('button', 'fconf-yes'); yes.append(iconSvg('logout', 15), span('', 'unpair')); yes.onclick = () => { vibrate(15); close(); unpair(); };
    b.append(no, yes); sh.append(b);
  });
  more.append(row('unpair this phone', 'needs a new pin to come back', un));
  stage.append(page);
}
function startClose() {
  const S = Z.startOpen; if (!S) return;
  Z.startOpen = null; Z.appsEl = null; renderRail(); watch();
  if (!MOTION) return S.bg.remove();
  S.bg.classList.add('out'); setTimeout(() => S.bg.remove(), 180);
}
function appsDraw(wave) {
  const A = Z.apps; const list = Z.appsEl?.querySelector('.alist');
  if (!list) return;
  list.innerHTML = '';
  if (!A.list) { list.append(div('dim small', A.err || 'reading apps…')); return; }
  const byId = new Map(A.list.map((a) => [a.id, a]));
  const grid = (apps) => { const g = div('agrid'); for (const a of apps) g.append(appTile(a)); return g; };
  const q = A.q.trim().toLowerCase();
  if (q) {
    const hits = A.list.filter((a) => a.name.toLowerCase().includes(q));
    list.append(div('alabel', hits.length ? `${hits.length} found` : 'no app matches "' + A.q + '"'), grid(hits));
    return;
  }
  // pinned, like Start: folders and single apps in your order
  const pg = div('agrid');
  for (const it of A.layout) {
    if (it.type === 'group') pg.append(folderTile(it));
    else if (byId.has(it.id)) pg.append(appTile(byId.get(it.id)));
  }
  list.append(div('alabel', 'pinned · follows Start on the pc'), pg);
  if (wave && MOTION) [...pg.children].forEach((t, i) => { t.style.animationDelay = Math.min(i, 24) * 18 + 'ms'; t.classList.add('wave'); });
  const rec = A.recent.map((id) => byId.get(id)).filter(Boolean);
  if (rec.length) list.append(div('alabel', 'recent'), grid(rec));
  list.append(div('alabel', `all apps · ${A.list.length}`));
  let letter = null; let g = null;
  for (const a of A.list) {
    const L = /^[a-z]/i.test(a.name) ? a.name[0].toUpperCase() : '#';
    if (L !== letter) { letter = L; g = div('agrid'); list.append(div('aletterhead', L), g); }
    g.append(appTile(a));
  }
}
// While the apps page is open, ask the PC every 15 s whether Start changed (cheap: it checks one file's time).
setInterval(() => {
  if (!zonesActive() || !Z.startOpen || document.hidden || !Z.apps?.list) return;
  appsCall({ op: 'sync' }, (d) => {
    if (!d.changed) return;
    Z.apps.layout = d.layout;
    if (!Z.apps.q && !document.querySelector('.afold-bg')) { appsDraw(); toast('pinned apps updated from Start'); }
  }, () => {});
}, 15000);
function appsSaveLayout(msg) {
  appsCall({ op: 'layout', layout: Z.apps.layout }, () => { if (msg) toast(msg); });
  appsDraw();
}
/** A small sheet over the screen; returns a close function. */
function appSheet(title, fill) {
  const bg = div('zdrop-bg afold-bg'); const sh = div('afold-sheet');
  const close = () => { if (!MOTION) return bg.remove(); bg.classList.add('out'); setTimeout(() => bg.remove(), 160); };
  sh.append(div('alabel', title)); fill(sh, close);
  bg.onclick = (e) => { if (e.target === bg) close(); };
  bg.append(sh); document.body.append(bg);
  return close;
}
function nameInput(value, onOk, focus = true) {
  const row = div('zrow'); const i = el('input', 'asearch'); i.value = value; i.placeholder = 'folder name'; i.maxLength = 40;
  const ok = el('button', 'chip on', 'save'); ok.onclick = () => { const v = i.value.trim(); if (v) onOk(v); };
  i.onkeydown = (e) => { if (e.key === 'Enter') ok.click(); };
  row.append(i, ok); if (focus) setTimeout(() => i.focus(), 50);
  return row;
}
const findGroupOf = (id) => Z.apps.layout.find((it) => it.type === 'group' && it.apps.includes(id));
/** Hold an app: pin / unpin, put it in a folder, take it out. */
function appMenu(a) {
  const L = Z.apps.layout;
  appSheet(a.name, (sh, close) => {
    const opt = (label, fn) => { const b = el('button', 'aopt', label); b.onclick = () => { close(); fn(); }; sh.append(b); };
    const pinned = L.some((it) => it.type === 'app' && it.id === a.id);
    const inG = findGroupOf(a.id);
    // Pins follow Start on the PC (Windows has no way for us to pin there), so only folders are edited here.
    if (!pinned && !inG) { sh.append(div('dim small', 'not pinned in Start · pin it there on the PC and it shows up here in a few seconds')); return; }
    if (inG) opt(`remove from ${inG.name}`, () => { inG.apps = inG.apps.filter((x) => x !== a.id); appsSaveLayout('removed from ' + inG.name); });
    const move = (gr) => {
      for (const it of L) if (it.type === 'group') it.apps = it.apps.filter((x) => x !== a.id);
      Z.apps.layout = L.filter((it) => !(it.type === 'app' && it.id === a.id)); // a folder member is not also a single pin
      gr.apps.push(a.id); appsSaveLayout(`added to ${gr.name}`);
    };
    for (const gr of L.filter((it) => it.type === 'group' && it !== inG)) opt(`add to ${gr.name}`, () => move(gr));
    sh.append(div('alabel', 'new folder'), nameInput('', (v) => { close(); const gr = { type: 'group', name: v, apps: [] }; L.push(gr); move(gr); }));
  });
}
/** A pinned folder: up to 4 small icons; tap opens it, hold to rename or delete. */
function folderTile(gr) {
  const byId = new Map(Z.apps.list.map((a) => [a.id, a]));
  const apps = gr.apps.map((id) => byId.get(id)).filter(Boolean);
  const b = el('button', 'atile afold'); b.title = gr.name;
  const ic = div('afold-ic');
  for (const a of apps.slice(0, 4)) { if (a.icon) { const i = el('img'); i.src = a.icon; i.alt = ''; ic.append(i); } else ic.append(span('aletter', a.name[0])); }
  b.append(ic, span('aname', gr.name));
  holdTap(b, () => appSheet(`${gr.name} · ${apps.length}`, (sh, close) => {
    if (!apps.length) sh.append(div('dim small', 'empty · hold any app and pick "add to ' + gr.name + '"'));
    const g = div('agrid'); for (const a of apps) g.append(appTile(a, close)); sh.append(g);
  }), () => appSheet(gr.name, (sh, close) => {
    sh.append(div('alabel', 'rename'), nameInput(gr.name, (v) => { close(); gr.name = v; appsSaveLayout('renamed to ' + v); }));
    const del = el('button', 'aopt c-red', 'delete folder (its apps stay in all apps)');
    del.onclick = () => { close(); Z.apps.layout = Z.apps.layout.filter((it) => it !== gr); appsSaveLayout('folder deleted'); };
    sh.append(del);
  }));
  return b;
}
/** tap / hold on one element; Android's own long-press menu is blocked so it can't cancel the hold. */
function holdTap(b, onTap, onHold) {
  let t = null; let held = false;
  b.addEventListener('pointerdown', () => { held = false; t = setTimeout(() => { held = true; vibrate(20); onHold(); }, 450); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(ev, () => clearTimeout(t)); // scrolling cancels the hold
  b.oncontextmenu = (e) => e.preventDefault();
  b.onclick = () => { if (!held) onTap(); };
}
/** One app: tap opens it on the PC (or brings it to the front), hold for pin / folder options. */
function appTile(a, onOpen) {
  const b = el('button', 'atile'); b.title = a.name;
  if (a.icon) { const i = el('img'); i.src = a.icon; i.alt = ''; b.append(i); } else b.append(span('aletter', (a.name[0] || '?').toUpperCase()));
  b.append(span('aname', a.name));
  holdTap(b, () => {
    vibrate(10); onOpen?.();
    appsCall({ op: 'launch', id: a.id }, (d) => { Z.apps.recent = d.recent; toast(d.message); if (!Z.apps.q) appsDraw(); });
  }, () => { onOpen?.(); appMenu(a); });
  return b;
}

// ------------------------------------------------------------------ display extras
let dispRid = 0;
const dispWait = new Map();
// A request whose answer never comes (the phone slept, the link blinked, the PC restarted) used to leave its page
// "loading" for good. Now it fails after a while, and every waiting request fails at once when we reconnect,
// so the page can simply ask again.
function dispCall(msg, cb) {
  const rid = 'dp' + (++dispRid);
  const fail = (why) => { if (dispWait.get(rid) !== cb) return; dispWait.delete(rid); cb?.onErr?.(why); };
  dispWait.set(rid, cb);
  if (!send({ t: 'disp', rid, ...msg })) return setTimeout(() => fail('not connected'));
  setTimeout(() => fail('no answer from the pc'), /prune|project|rmi|desktop|dockerdo/.test(msg.op) ? 6 * 60000 : 45000);
}
/** A newer phone app on the PC (dist\\PhoneDeck.apk)? Then Start shows "update app". */
function appUpdateCheck() {
  const mine = native?.version?.(); if (!mine) return; // only inside the Android app
  const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 4; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
  fetch('/api/app-version', { cache: 'no-store' }).then((r) => r.json()).then((v) => {
    Z.update = v.name && newer(v.name, mine) ? v : null;
    renderRail();
    if (Z.update && LS.get('updToast') !== v.name) { LS.set('updToast', v.name); toast(`app update ${v.name} ready · open Start to install`); }
  }).catch(() => {});
}
window.onUpdate = (st) => toast(st === 'downloading' ? 'downloading the update…' : st === 'ready' ? 'tap Update on the next screen' : 'update: ' + st, !/^(downloading|ready)$/.test(st));
function appUpdateNow() {
  if (native?.installUpdate) native.installUpdate(location.origin + '/app.apk');
  else location.assign('/app.apk'); // older app: plain download, then tap it in the notification bar
}
function dispFailAll(why) { for (const [rid, cb] of [...dispWait]) { dispWait.delete(rid); cb?.onErr?.(why); } }
/** Small live pictures of each screen, only while the display page is open. */
function dispThumbs() {
  Z.thumbAt = Date.now();
  dispCall({ op: 'thumbs' }, (d) => {
    Z.thumbs = d.thumbs || {};
    const st = JSON.stringify(d.state);
    if (st !== JSON.stringify(Z.disp)) { Z.disp = d.state; if (zonesActive() && Z.zone === 'display' && !Z.drag) return renderZone(); }
    for (const s of root.querySelectorAll('.dthumb[data-dev]')) paintThumb(s);
  });
}
function paintThumb(s) {
  const t = Z.thumbs?.[s.dataset.dev];
  if (!t) return;
  s.style.backgroundImage = `url("${t}")`;
  s.classList.add('thumb');
}
setInterval(() => { if (zonesActive() && Z.zone === 'display' && !document.hidden) dispThumbs(); }, 5000);
/** night · awake · lock · dark · scale: one row of small chips, green = on. */

/**
 * The phone as the PC's mouse and keyboard.
 * One finger: move · tap: click · two-finger tap: right click · two fingers up/down: scroll.
 */
/** A text box whose typing goes to the PC, plus a row of special keys. Used by the touchpad and the live view. */
function pcKeyboard(pd) {
  const kb = el('input', 'asearch tkb'); kb.placeholder = 'type here → goes to the pc'; kb.autocapitalize = 'off'; kb.autocomplete = 'off'; kb.spellcheck = false;
  const reset = () => { kb.value = ' '; };
  reset();
  let composing = false;
  kb.addEventListener('compositionstart', () => { composing = true; });
  const flush = () => {
    const val = kb.value;
    if (val.length === 0) pd({ op: 'key', key: 'backspace' });
    else if (val.length > 1) pd({ op: 'text', text: val.slice(1) });
    reset();
  };
  kb.addEventListener('compositionend', () => { composing = false; flush(); });
  kb.addEventListener('input', () => { if (!composing) flush(); });
  kb.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pd({ op: 'key', key: 'enter' }); } });
  const keys = div('tkeys');
  for (const [label, key] of [['esc', 'esc'], ['tab', 'tab'], ['⌫', 'backspace'], ['↵', 'enter'], ['←', 'left'], ['↑', 'up'], ['↓', 'down'], ['→', 'right'], ['win', 'win'], ['alt+tab', 'alt+tab'], ['ctrl+c', 'ctrl+c'], ['ctrl+v', 'ctrl+v'], ['ctrl+z', 'ctrl+z'], ['clipboard', 'win+v'], ['emoji', 'win+period']]) {
    const b = el('button', 'chip', label);
    b.onclick = () => { vibrate(6); pd({ op: 'key', key }); };
    keys.append(b);
  }
  return { kb, keys };
}

function touchpad() {
  const v = div('shotview tpad');
  const pd = (msg) => send({ t: 'pad', ...msg });
  const bar = div('livebar');
  const kb = el('input', 'asearch tkb'); kb.placeholder = 'type here → goes to the pc'; kb.autocapitalize = 'off'; kb.autocomplete = 'off'; kb.spellcheck = false;
  // The field always holds one space: a shorter value means backspace, anything after it is new text.
  const reset = () => { kb.value = ' '; };
  reset();
  let composing = false;
  kb.addEventListener('compositionstart', () => { composing = true; });
  const flush = () => {
    const val = kb.value;
    if (val.length === 0) pd({ op: 'key', key: 'backspace' });
    else if (val.length > 1) pd({ op: 'text', text: val.slice(1) });
    reset();
  };
  kb.addEventListener('compositionend', () => { composing = false; flush(); });
  kb.addEventListener('input', () => { if (!composing) flush(); });
  kb.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pd({ op: 'key', key: 'enter' }); } });
  const close = el('button', 'chip', 'close');
  close.onclick = () => { if (dragOnNow) pd({ op: 'up', b: 'l' }); v.remove(); };
  bar.append(kb, close);
  const keys = div('tkeys');
  for (const [label, key] of [['esc', 'esc'], ['tab', 'tab'], ['⌫', 'backspace'], ['↵', 'enter'], ['←', 'left'], ['↑', 'up'], ['↓', 'down'], ['→', 'right'], ['win', 'win'], ['alt+tab', 'alt+tab'], ['ctrl+c', 'ctrl+c'], ['ctrl+v', 'ctrl+v'], ['ctrl+z', 'ctrl+z']]) {
    const b = el('button', 'chip', label);
    b.onclick = () => { vibrate(6); pd({ op: 'key', key }); };
    keys.append(b);
  }
  const body = div('tbody');
  const area = div('tarea'); area.append(div('dim small', 'move · tap = click · 2-finger tap = right click · 2 fingers = scroll · tap the box on top to type'));
  const side = div('tside');
  const lb = el('button', 'key', 'left'); const rb = el('button', 'key', 'right'); const db = el('button', 'key', 'hold');
  lb.onclick = () => { vibrate(6); pd({ op: 'click', b: 'l' }); };
  rb.onclick = () => { vibrate(6); pd({ op: 'click', b: 'r' }); };
  let dragOnNow = false; // "hold" keeps the left button down, for dragging or selecting text
  db.onclick = () => { vibrate(10); dragOnNow = !dragOnNow; db.classList.toggle('on', dragOnNow); pd({ op: dragOnNow ? 'down' : 'up', b: 'l' }); };
  side.append(lb, rb, db);
  body.append(area, side);
  v.append(bar, keys, body);

  // ---- gestures
  const pts = new Map(); let maxPts = 0; let t0 = 0; let moved = 0;
  let accX = 0; let accY = 0; let accS = 0; let timer = null;
  const pump = () => {
    timer = null;
    const dx = Math.trunc(accX); const dy = Math.trunc(accY);
    if (dx || dy) { pd({ op: 'move', dx, dy }); accX -= dx; accY -= dy; }
    const s = Math.trunc(accS / 6) * 40; // about one wheel notch per 18 px of finger travel
    if (s) { pd({ op: 'wheel', n: -s }); accS -= (s / 40) * 6; }
  };
  const later = () => { if (!timer) timer = setTimeout(pump, 16); };
  area.addEventListener('pointerdown', (e) => {
    area.setPointerCapture(e.pointerId);
    if (!pts.size) { maxPts = 0; t0 = Date.now(); moved = 0; }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    maxPts = Math.max(maxPts, pts.size);
  });
  area.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p.x; const dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    moved += Math.abs(dx) + Math.abs(dy);
    if (pts.size >= 2) { accS += dy / pts.size; later(); return; }
    const speed = Math.hypot(dx, dy);
    const gain = 1.6 + Math.min(3, speed * 0.12); // faster finger = further pointer
    accX += dx * gain; accY += dy * gain; later();
  });
  const up = (e) => {
    if (!pts.delete(e.pointerId) || pts.size) return;
    if (Date.now() - t0 < 250 && moved < 12) { vibrate(6); pd({ op: 'click', b: maxPts >= 2 ? 'r' : 'l' }); }
  };
  area.addEventListener('pointerup', up); area.addEventListener('pointercancel', up);
  document.body.append(v);
}


function modeSheet(d) {
  const [res, hz] = d.cur.split('@');
  const set = (r, z, confirm) => {
    const [w, h] = r.split('x');
    dispCall({ op: 'setmode', w, h, hz: z }, (nd) => {
      Z.lapMode = nd; renderZone();
      if (!confirm) { toast(`laptop at ${z} Hz`); return; }
      let left = 15; let timer = null;
      const close = appSheet('keep this resolution?', (sh, close2) => {
        const msg = div('dim small', ''); const tick = () => { msg.textContent = `going back to ${res.replace('x', '×')} in ${left} s`; };
        tick(); timer = setInterval(() => { if (--left <= 0) { clearInterval(timer); close2(); set(res, z, false); toast('went back to ' + res.replace('x', '×')); } else tick(); }, 1000);
        const keep = el('button', 'aopt', 'keep ' + r.replace('x', '×')); keep.onclick = () => { clearInterval(timer); close2(); toast('kept ' + r.replace('x', '×')); };
        const back = el('button', 'aopt', 'go back now'); back.onclick = () => { clearInterval(timer); close2(); set(res, z, false); };
        sh.append(msg, keep, back);
      });
      void close;
    });
  };
  appSheet('laptop screen', (sh, close) => {
    sh.append(div('alabel', 'refresh rate'));
    const rates = div('zrow pcrow');
    for (const m of d.modes.filter((x) => x.startsWith(res + '@'))) {
      const z = m.split('@')[1];
      const c = el('button', 'chip' + (z === hz ? ' on' : ''), z + ' Hz');
      c.onclick = () => { if (z === hz) return; vibrate(8); close(); set(res, z, false); };
      rates.append(c);
    }
    sh.append(rates, div('alabel', 'resolution'));
    const seen = new Set();
    for (const m of [...d.modes].sort((a, b) => parseInt(b) - parseInt(a))) {
      const r = m.split('@')[0];
      if (seen.has(r)) continue; seen.add(r);
      const [w, h] = r.split('x').map(Number);
      if (Math.abs(w / h - 16 / 9) > 0.02 && r !== res) continue; // keep the list short: same shape as the panel
      const z = d.modes.includes(r + '@' + hz) ? hz : d.modes.find((x) => x.startsWith(r + '@')).split('@')[1];
      const o = el('button', 'aopt' + (r === res ? ' cur' : ''), r.replace('x', '×') + (r === res ? '  · now' : ''));
      o.onclick = () => { if (r === res) return; vibrate(8); close(); set(r, z, true); };
      sh.append(o);
    }
  });
}
/** Hold a screen in the map: save a full screenshot on the PC and show it here. */
/** Full-size live view of one screen, a new frame about every second while it is open. */
function liveView(dev) {
  const v = div('shotview live');
  const bar = div('livebar');
  const title = span('', ''); const dot = span('livedot', '● live');
  const img = el('img');
  let cur = dev; let open = true; let timer = null; let stamp = 0;
  const name = () => screenName(Z.screens.find((m) => m.dev === cur) || { name: '' });
  const btn = (label, fn) => { const b = el('button', 'chip', label); b.onclick = (e) => { e.stopPropagation(); vibrate(8); fn(); }; return b; };
  const others = Z.screens.filter((m) => m.dev !== dev);
  bar.append(title, dot, span('ztabs-sp'));
  if (others.length) bar.append(btn('other screen', () => { cur = Z.screens.find((m) => m.dev !== cur)?.dev || cur; title.textContent = name(); if (video) play(); }));
  // touch control: on = your taps click on the PC screen; off = only looking (remembered)
  let control = LS.get('liveTouch', false);
  const ctl = btn(control ? 'touch on' : 'touch off', () => { control = !control; LS.set('liveTouch', control); ctl.textContent = control ? 'touch on' : 'touch off'; ctl.classList.toggle('on', control); v.classList.toggle('touch', control); });
  ctl.classList.toggle('on', control); v.classList.toggle('touch', control);
  const pd = (msg) => send({ t: 'pad', ...msg });
  const kbBox = div('livekb'); kbBox.hidden = true;
  const { kb, keys } = pcKeyboard(pd); kbBox.append(kb, keys);
  const kbBtn = btn('keyboard', () => { kbBox.hidden = !kbBox.hidden; kbBtn.classList.toggle('on', !kbBox.hidden); if (!kbBox.hidden) kb.focus(); });
  bar.append(ctl, kbBtn, btn('screenshot', () => dispCall({ op: 'shot', dev: cur }, (d) => toast('saved · ' + d.path))), btn('close', () => stop()));
  title.textContent = name();
  const stop = () => { open = false; clearTimeout(timer); endVideo(); if (!MOTION) return v.remove(); v.classList.add('out'); setTimeout(() => v.remove(), 150); };
  const soon = () => { if (video) return; clearTimeout(timer); timer = setTimeout(next, 250); }; // pictures mode: show the result of a touch quickly

  // ---- smooth mode: real video (H.264) from the PC, played through MediaSource. Falls back to pictures.
  const TYPE = 'video/mp4; codecs="avc1.640028"';
  let video = !!(window.MediaSource && MediaSource.isTypeSupported(TYPE));
  const vid = el('video'); vid.muted = true; vid.playsInline = true; vid.autoplay = true;
  let abort = null; let gen = 0;
  const endVideo = () => { gen++; if (abort) abort.abort(); abort = null; if (vid.src) { URL.revokeObjectURL(vid.src); vid.removeAttribute('src'); vid.load(); } };
  const toPictures = () => { if (!open || !video) return; video = false; endVideo(); vid.replaceWith(img); dot.textContent = '● live'; next(); };
  const play = () => {
    endVideo(); const mine = gen;
    dispCall({ op: 'stream', dev: cur }, (k) => {
      if (!open || mine !== gen) return;
      const ms = new MediaSource(); vid.src = URL.createObjectURL(ms);
      ms.addEventListener('sourceopen', async () => {
        let sb; const queue = [];
        try { sb = ms.addSourceBuffer(TYPE); } catch { return toPictures(); }
        const pump = () => {
          if (mine !== gen || sb.updating || ms.readyState !== 'open') return;
          const b = vid.buffered;
          if (b.length && vid.currentTime - b.start(0) > 20) { sb.remove(0, vid.currentTime - 10); return; } // keep memory small
          if (!queue.length) return;
          const n = queue.reduce((a, c) => a + c.length, 0); const all = new Uint8Array(n); let o = 0;
          for (const c of queue.splice(0)) { all.set(c, o); o += c.length; }
          try { sb.appendBuffer(all); } catch { toPictures(); }
        };
        sb.addEventListener('updateend', () => {
          const b = vid.buffered;
          // stay at the live edge: if we fall behind, jump forward (this keeps it fast, not a growing delay)
          if (b.length && b.end(b.length - 1) - vid.currentTime > 0.35) vid.currentTime = b.end(b.length - 1) - 0.05;
          if (vid.paused) vid.play().catch(() => {});
          pump();
        });
        try {
          abort = new AbortController();
          const r = await fetch('/api/stream?k=' + k, { signal: abort.signal });
          if (!r.ok || !r.body) throw new Error('no stream');
          const rd = r.body.getReader();
          for (;;) { const { done, value } = await rd.read(); if (done || mine !== gen) break; queue.push(value); pump(); }
          if (mine === gen && open) toPictures(); // the stream ended by itself
        } catch (e) { if (mine === gen && open) toPictures(); }
      }, { once: true });
    });
  };
  const next = () => {
    if (!open) return;
    if (document.hidden) { timer = setTimeout(next, 1000); return; }
    const t0 = Date.now(); const mine = ++stamp;
    dispCall({ op: 'live', dev: cur }, (d) => {
      if (!open || mine !== stamp) return;
      img.src = d; dot.classList.toggle('beat');
      timer = setTimeout(next, Math.max(0, 1000 - (Date.now() - t0)));
    });
    // if the PC is slow or a frame is lost, try again
    clearTimeout(timer); timer = setTimeout(() => { if (mine === stamp) next(); }, 6000);
  };
  const stage = div('livestage'); stage.append(video ? vid : img);
  v.append(bar, kbBox, stage);

  // ---- touch: tap = click, hold = right click (menu), one finger = scroll, two fingers = zoom and move the view
  const at = (x, y) => {
    const m = Z.screens.find((s) => s.dev === cur); const r = (video ? vid : img).getBoundingClientRect();
    if (!m || !r.width) return null;
    const fx = (x - r.left) / r.width; const fy = (y - r.top) / r.height;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return null;
    return { x: Math.round(m.x + fx * m.w), y: Math.round(m.y + fy * m.h) };
  };
  const ripple = (x, y) => { const d = div('ripple'); d.style.left = x + 'px'; d.style.top = y + 'px'; v.append(d); setTimeout(() => d.remove(), 450); };
  const media = () => (video ? vid : img);
  let zs = 1; let zx = 0; let zy = 0; // zoom of the view on the phone (the PC is not touched)
  const zoomApply = () => { media().style.transform = zs > 1 ? `translate(${zx}px, ${zy}px) scale(${zs})` : ''; };
  const pts = new Map(); let t0 = 0; let start = null; let holdT = null; let moved = false; let pinch = null;
  let ax = 0; let ay = 0; // finger travel not yet sent as scroll
  const mid = () => { const [p, q] = [...pts.values()]; return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, d: Math.hypot(p.x - q.x, p.y - q.y) || 1 }; };
  stage.addEventListener('pointerdown', (e) => {
    stage.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    clearTimeout(holdT);
    if (pts.size === 2) { const m = mid(); pinch = { ...m, zs, zx, zy }; start = null; return; }
    if (pts.size > 2) return;
    t0 = Date.now(); start = { x: e.clientX, y: e.clientY }; moved = false; ax = 0; ay = 0;
    if (!control) return;
    holdT = setTimeout(() => {
      const p = start && !moved && at(start.x, start.y); if (!p) return;
      vibrate(20); ripple(start.x, start.y); pd({ op: 'moveto', ...p }); pd({ op: 'click', b: 'r' }); start = null; soon();
    }, 550);
  });
  stage.addEventListener('pointermove', (e) => {
    const old = pts.get(e.pointerId); if (!old) return;
    const now = { x: e.clientX, y: e.clientY }; pts.set(e.pointerId, now);
    if (pts.size === 2 && pinch) { // pinch to zoom, keeping the spot under the fingers in place
      const m = mid(); const r = stage.getBoundingClientRect();
      const ns = Math.min(5, Math.max(1, pinch.zs * m.d / pinch.d));
      const cx = pinch.x - r.left - r.width / 2; const cy = pinch.y - r.top - r.height / 2;
      zs = ns;
      zx = ns === 1 ? 0 : m.x - r.left - r.width / 2 - (cx - pinch.zx) * ns / pinch.zs;
      zy = ns === 1 ? 0 : m.y - r.top - r.height / 2 - (cy - pinch.zy) * ns / pinch.zs;
      zoomApply(); return;
    }
    if (pts.size !== 1 || !start) return;
    if (!moved && Math.hypot(now.x - start.x, now.y - start.y) < 10) return;
    if (!moved) { moved = true; clearTimeout(holdT); if (control) { const p = at(start.x, start.y); if (p) pd({ op: 'moveto', ...p }); } }
    const dx = now.x - old.x; const dy = now.y - old.y;
    if (!control) { if (zs > 1) { zx += dx; zy += dy; zoomApply(); } return; } // looking only: one finger moves the zoomed view
    ax += dx; ay += dy; const step = 14; // one finger scrolls the PC, like a phone page
    const nv = Math.trunc(ay / step); const nh = Math.trunc(ax / step);
    if (nv) { pd({ op: 'wheel', n: nv * 60 }); ay -= nv * step; soon(); }
    if (nh) { pd({ op: 'wheel', n: -nh * 60, h: true }); ax -= nh * step; soon(); }
  });
  const end = (e) => {
    if (!pts.delete(e.pointerId)) return;
    clearTimeout(holdT);
    if (pts.size === 1) { pinch = null; start = null; return; } // one finger left after a pinch: ignore it
    if (pts.size) return;
    if (pinch) { pinch = null; if (zs < 1.05) { zs = 1; zx = 0; zy = 0; zoomApply(); } return; }
    if (control && start && !moved && Date.now() - t0 < 550) { const p = at(start.x, start.y); if (p) { vibrate(6); ripple(start.x, start.y); pd({ op: 'moveto', ...p }); pd({ op: 'click', b: 'l' }); soon(); } }
    start = null;
  };
  stage.addEventListener('dblclick', () => { if (!control) { zs = 1; zx = 0; zy = 0; zoomApply(); } });
  stage.addEventListener('pointerup', end); stage.addEventListener('pointercancel', end);
  document.body.append(v);
  if (video) { dot.textContent = '● smooth'; play(); } else next();
}
function shotHold(s, dev) {
  let t = null;
  const clear = () => clearTimeout(t);
  s.addEventListener('pointerdown', () => {
    clear();
    t = setTimeout(() => {
      Z.shotAt = Date.now(); vibrate(25); toast('taking screenshot…');
      dispCall({ op: 'shot', dev }, (d) => {
        const v = div('shotview'); const img = el('img'); img.src = d.img;
        v.append(img, div('dim small', 'saved · ' + d.path + ' · tap to close'));
        v.onclick = () => v.remove();
        document.body.append(v);
      });
    }, 600);
  });
  s.addEventListener('pointermove', (e) => { if (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) clear(); });
  s.addEventListener('pointerup', clear); s.addEventListener('pointercancel', clear);
}

function setLevel(m, kind, v) {
  const targets = [m];
  for (const t of targets) {
    t[kind] = v;
    clearTimeout(t['_t' + kind]);
    t['_t' + kind] = setTimeout(() => send({ t: kind, dev: t.laptop ? 'laptop' : t.dev, level: v }, true), 120);
  }
}

/** 270° brightness dial for one screen. */

function hSlider(value, onSet, color) {
  const bar = div('hslider');
  const fill = div('hfill'); fill.style.width = Math.max(0, value) + '%'; fill.style.background = color;
  bar.append(fill);
  dragOn(bar, (e) => {
    const r = bar.getBoundingClientRect();
    const v = Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 100);
    fill.style.width = v + '%';
    const lab = bar.previousElementSibling?.lastElementChild; if (lab) lab.textContent = v;
    onSet(v);
  });
  return bar;
}

const appColor = (a) => ({ code: '#4ADE80', chrome: '#67E8F9', msedge: '#67E8F9', firefox: '#FACC15', spotify: '#C084FC', discord: '#C084FC' }[String(a).toLowerCase()] || '#8BA294');


// Five snap layouts; tap a cell to put the focused window there.
const LAYOUTS = [
  [[0, 0, 500, 1000], [500, 0, 500, 1000]],
  [[0, 0, 667, 1000], [667, 0, 333, 1000]],
  [[0, 0, 333, 1000], [333, 0, 334, 1000], [667, 0, 333, 1000]],
  [[0, 0, 500, 500], [500, 0, 500, 500], [0, 500, 500, 500], [500, 500, 500, 500]],
  [[0, 0, 1000, 1000]],
];
/** "left ½", "top-right ¼", "maximize"… for a snap cell, in 0..1000 units. */
const winLabel = (w) => (w.app.toLowerCase() === 'applicationframehost' ? w.title : prettyApp(w.app));
function winSheet(w) {
  const op = (o, extra) => send({ t: 'win', op: o, hwnd: w.hwnd, rid: newRid(), ...extra });
  appSheet(winLabel(w), (sh, close) => {
    sh.classList.add('wsheet');
    if (w.title && w.title !== winLabel(w)) sh.append(div('dim small wtitle', w.title));
    // the everyday actions as big icon tiles
    const tiles = div('dgrid wtiles');
    const tile = (glyph, label, fn) => {
      const b = el('button', 'dsw act'); const ic = makeIcon(glyph, 16); ic.classList.add('dg');
      b.append(ic, span('', label)); b.onclick = () => { vibrate(8); close(); fn(); }; tiles.append(b);
    };
    tile('arrow', 'front', () => op('focus'));
    tile(w.max ? 'split' : 'box', w.max ? 'restore' : 'maximize', () => op('max'));
    if (!w.min) tile('download', 'minimize', () => op('min'));
    if (Z.screens.length > 1) tile('switch', 'other screen', () => op('other'));
    sh.append(tiles);
    // desktops as chips: the one it is on is marked, tap another to send it there
    if ((Z.vd || []).length > 1) {
      const row = div('zrow pcrow wdesks');
      for (const d of Z.vd) {
        const c = el('button', 'chip' + (d.cur ? ' on' : ''), d.name.toLowerCase());
        if (d.cur) c.disabled = true;
        else c.onclick = () => { vibrate(8); close(); dispCall({ op: 'vdmove', hwnd: w.hwnd, id: d.id }, (l) => { Z.vd = l; toast('moved to ' + d.name.toLowerCase()); }); };
        row.append(c);
      }
      sh.append(div('alabel', 'move to desktop'), row);
    }
    // Close needs a second tap, like lock: it is the one action here you can't take back.
    const x = el('button', 'wclose', 'close window');
    x.onclick = () => {
      if (!x.classList.contains('arm')) { vibrate(15); x.classList.add('arm'); x.textContent = 'tap again to close ' + winLabel(w); setTimeout(() => { x.classList.remove('arm'); x.textContent = 'close window'; }, 3000); return; }
      vibrate(20); close(); op('close');
    };
    sh.append(x);
  });
}

// ------------------------------------------------------------------ workspaces: saved window layouts
/** Windows virtual desktops: tap to switch, + new, hold one for more. Both screens switch together (that's how Windows works). */
const vdName = () => ((Z.vd || []).find((d) => d.cur)?.name || '').toLowerCase();
function vdSection() {
  const box = div('wsbox');
  const go = (msg) => dispCall(msg, (d) => { Z.vd = d; draw(); document.querySelectorAll('.nvd').forEach((x) => { x.textContent = vdName(); }); });
  const draw = () => {
    box.replaceChildren();
    const row = div('zrow pcrow');
    (Z.vd || []).forEach((d, i) => {
      const b = el('button', 'chip' + (d.cur ? ' on' : ''), d.name.toLowerCase());
      holdTap(b, () => { if (d.cur) return; vibrate(10); b.classList.add('spin'); go({ op: 'vdgo', i }); },
        () => appSheet(`desktop · ${d.name.toLowerCase()}`, (sh, close) => {
          const opt = (label, fn) => { const o = el('button', 'aopt', label); o.onclick = () => { close(); fn(); }; sh.append(o); };
          if (!d.cur) opt('switch to it', () => go({ op: 'vdgo', i }));
          sh.append(div('alabel', 'rename'), nameInput(d.name, (v) => { close(); go({ op: 'vdname', id: d.id, name: v }); }, false));
          const open = div('dim small vdwins', 'open here: …');
          sh.append(div('alabel', 'open on this desktop'), open);
          dispCall({ op: 'vdwins', id: d.id }, (l) => { open.textContent = l.length ? [...new Set(l.map((w) => winLabel(w).toLowerCase()))].join(' · ') : 'nothing open'; });
          if ((Z.vd || []).length > 1) {
            const o = el('button', 'aopt', 'close this desktop'); let armed = false;
            o.onclick = () => {
              if (!armed) { armed = true; o.textContent = 'sure? its windows move to the next desktop'; return; }
              close(); vibrate(15);
              // Windows closes the desktop you are on, so switch to it first
              dispCall({ op: 'vdgo', i }, () => go({ op: 'vdclose' }));
            };
            sh.append(o);
          }
        }));
      row.append(b);
    });
    const add = el('button', 'chip', '+ new');
    add.onclick = () => { vibrate(10); go({ op: 'vdnew' }); };
    row.append(add);
    box.append(row, div('dim small', 'tap to switch · hold for more · both screens switch together'));
  };
  Z.vdDraw = () => { if (box.isConnected) draw(); };
  go({ op: 'vd' });
  draw();
  return box;
}

function wsSection() {
  const box = div('wsbox');
  const draw = () => {
    box.replaceChildren();
    const row = div('zrow pcrow');
    for (const w of Z.ws || []) {
      const b = el('button', 'chip', w.name);
      holdTap(b, () => { vibrate(10); b.classList.add('spin'); dispCall({ op: 'wsload', name: w.name }, (d) => { b.classList.remove('spin'); toast(d.message); }); },
        () => appSheet(`workspace · ${w.name} · ${w.count} windows`, (sh, close) => {
          const opt = (label, fn) => { const o = el('button', 'aopt', label); o.onclick = () => { close(); fn(); }; sh.append(o); };
          opt('put windows back', () => b.click());
          opt('save the current windows into it', () => wsCall({ op: 'wssave', name: w.name }));
          sh.append(div('alabel', 'rename'), nameInput(w.name, (v) => { close(); wsCall({ op: 'wsrename', name: w.name, to: v }); }, false));
          opt('delete', () => wsCall({ op: 'wsdel', name: w.name }));
        }));
      row.append(b);
    }
    const add = el('button', 'chip', '+ save');
    add.onclick = () => appSheet('save current windows as', (sh, close) => sh.append(nameInput('', (v) => { close(); wsCall({ op: 'wssave', name: v }); })));
    row.append(add);
    box.append(row);
    if (!(Z.ws || []).length) box.append(div('dim small', 'save where your windows are · tap to put them back'));
  };
  const wsCall = (msg) => dispCall(msg, (d) => { Z.ws = d.list; draw(); toast(d.message); });
  if (!Z.ws) dispCall({ op: 'ws' }, (d) => { Z.ws = d; draw(); });
  draw();
  return box;
}

function layName(L, [x, y, w, h]) {
  if (L.length === 1) return 'maximize';
  const frac = { 500: '½', 333: '⅓', 334: '⅓', 667: '⅔' }[w] || '';
  const col = x === 0 ? 'left' : x + w >= 1000 ? 'right' : 'middle';
  if (h < 1000) return `${y === 0 ? 'top' : 'bottom'}-${col} ¼`;
  return `${col} ${frac}`;
}

// ------------------------------------------------------------------ ⋯ menu
// "zones" button in the classic bottom nav, to come back.
(() => {
  const nav = $('#bottomNav');
  const b = el('button', 'zback', 'zones');
  b.onclick = showZones;
  nav.prepend(b);
})();

// ------------------------------------------------------------------ hooks into app.js
const _onMessage = onMessage;
onMessage = function (m) {
  switch (m.t) {
    case 'stats':
      Z.stats.push(m); if (Z.stats.length > 60) Z.stats.shift();
      if (zonesActive()) { renderBar(); if (Z.zone === 'sys' && !Z.drag && !Z.sysTouch) renderZone(); }
      return;
    case 'media': Z.media = m; return;
    case 'mediaList': {
      const sig = (l) => JSON.stringify((l || []).map((x) => ({ ...x, position: 0, at: 0 })));
      const changed = sig(Z.mlist) !== sig(m.list);
      Z.mlist = m.list || [];
      if (zonesActive() && Z.zone === 'media' && Z.spotify.mediaTab === 'now' && !Z.drag) { if (changed) renderZone(); else tickMedia(); }
      return;
    }
    case 'obs': Z.obs = m.state; if (zonesActive() && Z.zone === 'media' && Z.spotify.mediaTab === 'obs' && !Z.drag) renderZone(); return;
    case 'obsResult': {
      const cb = obsWait.get(m.rid); obsWait.delete(m.rid);
      if (!m.ok) { toast(m.message, true); if (m.op !== 'status') obsCall({ op: 'status' }, (st) => { Z.obs = st; renderZone(); }); return; }
      if (m.op === 'status') { Z.obs = m.data; if (zonesActive() && Z.zone === 'media') renderZone(); }
      cb?.(m.data);
      return;
    }
    case 'mediaArt': {
      if (Z.arts[m.key] === (m.art || '')) return;
      Z.arts[m.key] = m.art || '';
      const keys = Object.keys(Z.arts); if (keys.length > 16) delete Z.arts[keys[0]];
      if (zonesActive() && Z.zone === 'media' && !Z.drag) renderZone();
      return;
    }
    case 'power': if (m.ev === 'now') { vibrate([300, 100, 300]); toast(`timer: pc ${POWER[m.what]?.verb || m.what} now`); } return;
    case 'focustimer': // the focus timer ended on the pc ('focus' is taken: the PC's focused window)
      if (m.ev === 'done') { vibrate([400, 150, 400, 150, 600]); toast(m.kind === 'break' ? 'break is over — back to it' : `focus done · ${m.mins} min 🎉`); if (Z.zone === 'focus') focusLoad(true); }
      return;
    case 'sessions': Z.sessions = m.list || []; if (zonesActive() && Z.zone === 'media' && !Z.drag) renderZone(); return;
    case 'windows':
      Z.windows = m.list || [];
      if (m.screens) Z.screens = mergeScreens(m.screens);
      if (zonesActive()) { renderBar(); if (Z.zone === 'display' && !Z.drag) renderZone(); }
      return;
    case 'vd': Z.vd = m.list || []; Z.vdDraw?.(); document.querySelectorAll('.nvd').forEach((x) => { x.textContent = vdName(); }); return;
    case 'screens': Z.screens = mergeScreens(m.list || []); if (zonesActive() && Z.zone === 'display') renderZone(); return;
    case 'bri': case 'con': {
      for (const s of Z.screens) if (s.dev === m.dev || (m.dev === 'laptop' && s.laptop)) s[m.t] = m.level;
      if (zonesActive() && Z.zone === 'display' && !Z.drag) renderZone();
      return;
    }
    case 'apps': {
      const w = appsWait.get(m.rid); appsWait.delete(m.rid);
      if (!w) return;
      if (m.ok) w.cb?.(m.data); else if (w.onErr) w.onErr(m.message); else toast(m.message, true);
      return;
    }
    case 'disp': {
      const cb = dispWait.get(m.rid); dispWait.delete(m.rid);
      if (!m.ok) { if (cb?.onErr) cb.onErr(m.message); else if (m.op !== 'thumbs') toast(m.message, true); return; }
      cb?.(m.data);
      return;
    }
    case 'spotify': {
      const w = spWait.get(m.rid);
      spWait.delete(m.rid);
      if (m.op === 'status' && m.ok && !w) { Z.spotify.status = m.data; if (m.data.connected) { spotifyLoad(); spotifyNow(); } renderZone(); return; }
      if (!w) return;
      if (m.ok) w.cb?.(m.data); else if (w.onErr) w.onErr(m.message); else toast(m.message, true);
      return;
    }
  }
  _onMessage(m);
  if (m.t === 'init') {
    dispFailAll('reconnected'); // answers to requests sent on the old connection will never come
    appUpdateCheck();
    if (Z.on && root.hidden && $('#appScreen').hidden === false) showZones();
    watch();
    if (zonesActive()) renderZone();
    if (Z.zone === 'media' && Z.spotify.mediaTab === 'lib') spotifyInit();
    else spotifyCall({ op: 'status' }, (st) => { Z.spotify.status = st; if (st.connected) { spotifyNow(); spotifyDevicesLoad(true); if (!Z.spotify.items[Z.spotify.kind]) spotifyLoad(); } }, () => {});
  }
  if (m.t === 'volume') { updateMaster(); if (zonesActive() && onTab('settings') && !Z.drag) renderZone(); }
  if (m.t === 'deck' || m.t === 'focus') { if (zonesActive() && !Z.drag) renderZone(); }
};
function mergeScreens(list) {
  // Keep levels the phone just set while the PC list was in flight.
  return list.map((n) => { const o = Z.screens.find((x) => x.dev === n.dev); return o && o._tbri ? { ...n, bri: o.bri, con: o.con } : n; });
}

const _onTile = onTile;
onTile = function (key, value) {
  _onTile(key, value);
  if (value && typeof value.ms === 'number') {
    const h = Z.lat[key] || (Z.lat[key] = []);
    h.push(value.ms); if (h.length > 40) h.shift();
  }
  if (zonesActive() && ['code', 'web'].includes(Z.zone) && !Z.drag && !Z.typing) renderZone();
};

const _onResult = onResult;
onResult = function (m) {
  const p = state.pending.get(m.rid);
  if (p?.button) {
    const b = p.button;
    const isRun = b.action?.type === 'command' || b.action?.type === 'macro';
    if (isRun && m.output && m.ms) {
      Z.runs.push({ label: b.label, ok: !!m.ok, ms: m.ms, code: m.output.code, at: Date.now() });
      if (Z.runs.length > 60) Z.runs.shift();
      LS.set('runs', Z.runs);
    }
  }
  _onResult(m);
};

const _showOutput = showOutput;
showOutput = function (out, ok, button) {
  if (!zonesActive()) return _showOutput(out, ok, button);
  const page = state.deck && deck().pages.find((pg) => pg.buttons.includes(button));
  const zone = page && ['code', 'web'].includes(page.id) ? page.id : 'code';
  Z.out = { zone, title: out.title, text: out.text, ok, code: out.code, ms: Z.runs[Z.runs.length - 1]?.ms };
  if (Z.zone !== zone && !['code', 'web'].includes(Z.zone)) setZone(zone);
  else if (Z.zone !== zone) Z.out.zone = Z.zone;
  renderZone();
};

const _render = render;
render = function () {
  _render();
  if (!zonesActive()) return;
  // Auto profiles switch the page; follow it when that page is a zone.
  const pg = deck().pages[state.page];
  // Only code/web follow the focused app; media, display and sys stay put while you use them.
  if (pg && ZONES.includes(pg.id) && ['code', 'web'].includes(pg.id) && ['code', 'web'].includes(Z.zone) && pg.id !== Z.zone && !Z.drag) { Z.zone = pg.id; LS.set('zone', pg.id); watch(); }
  if (!Z.drag) renderZone();
};

const _showApp = showApp;
showApp = function () {
  _showApp();
  if (Z.on) showZones();
};
const _closeEditor = closeEditor;
closeEditor = function () { _closeEditor(); if (zonesActive()) renderZone(); };

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') watch(); });
if (Z.on && $('#appScreen') && !$('#appScreen').hidden) showZones();
