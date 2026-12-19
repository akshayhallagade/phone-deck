// Focus page: meeting helpers (who is using the mic/camera, real mic mute, meeting-app keys)
// and a focus timer that runs here on the PC, so it ends properly even if the phone sleeps.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const FILE = path.join(require('./store').dataDir, 'focus.json'); // PHONEDECK_DATA aware, like every other data file
const VOL = path.join(__dirname, 'platform', 'volume.ps1');
const CAP = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\';

const run = (cmd, args, ms = 8000) => new Promise((res) => execFile(cmd, args, { windowsHide: true, timeout: ms, maxBuffer: 4 << 20 }, (e, out) => res(e ? '' : String(out))));

/** Friendly names for apps Windows lists as using the mic or camera. */
const NAMES = { 'ms-teams': 'Teams', msteams: 'Teams', teams: 'Teams', zoom: 'Zoom', chrome: 'Chrome', msedge: 'Edge', brave: 'Brave', firefox: 'Firefox', discord: 'Discord', slack: 'Slack', obs64: 'OBS', windowscamera: 'Camera', whatsappdesktop: 'WhatsApp', skype: 'Skype', whatsapp: 'WhatsApp', webex: 'Webex', ciscocollabhost: 'Webex' };
const nice = (key) => {
  const last = key.split('\\').pop();
  // "C:#Program Files#...#chrome.exe" (normal programs) or "Microsoft.WindowsCamera_8wekyb3d8bbwe" (store apps)
  const base = last.includes('#') ? last.split('#').pop().replace(/\.exe$/i, '') : last.split('_')[0].split('.').pop();
  return NAMES[base.toLowerCase()] || base;
};

/** Apps using the microphone / camera right now, from Windows' own record (the privacy icon uses the same). */
async function liveUse(kind) {
  const out = await run('reg', ['query', CAP + kind, '/s']);
  const live = [];
  for (const block of out.split(/\r?\n(?=HKEY)/)) {
    const key = block.split(/\r?\n/)[0].trim();
    const start = (block.match(/LastUsedTimeStart\s+REG_QWORD\s+0x([0-9a-f]+)/i) || [])[1];
    const stop = (block.match(/LastUsedTimeStop\s+REG_QWORD\s+0x([0-9a-f]+)/i) || [])[1];
    if (!start || stop !== '0' || start === '0') continue;
    const since = Number(BigInt('0x' + start) / 10000n - 11644473600000n); // Windows time -> ms
    live.push({ name: nice(key), since });
  }
  return live;
}

/** Meeting apps and their own shortcuts. Meet has no leave or share key. */
const KEYS = {
  teams: { mic: 'ctrl+shift+m', cam: 'ctrl+shift+o', hand: 'ctrl+shift+k', share: 'ctrl+shift+e', leave: 'ctrl+shift+h' },
  zoom: { mic: 'alt+a', cam: 'alt+v', hand: 'alt+y', share: 'alt+s', leave: 'alt+q' },
  meet: { mic: 'ctrl+d', cam: 'ctrl+e', hand: 'ctrl+alt+h' },
};
const LABEL = { teams: 'Teams', zoom: 'Zoom', meet: 'Google Meet' };
const BROWSERS = ['chrome', 'msedge', 'brave', 'firefox', 'vivaldi', 'opera'];

function createFocus({ hub, input, parseShortcut, broadcast }) {
  let S = { run: null, last: null, log: {}, done: [] };
  try { S = { ...S, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first time */ }
  const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(S)); } catch { /* disk full: keep going */ } };
  const day = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  let timer = null;

  /** Find the meeting window: the app that is using the mic first, else any open meeting app. */
  async function meetingWin() {
    const wins = await hub.call('windows');
    const found = [];
    for (const w of wins) {
      const a = String(w.app).toLowerCase(); const t = String(w.title);
      if (/^(ms-teams|msteams|teams)$/.test(a)) found.push({ kind: 'teams', w });
      else if (a === 'zoom' && !/^zoom( workplace)?$/i.test(t.trim())) found.push({ kind: 'zoom', w }); // the meeting, not the home window
      else if (a === 'zoom') found.push({ kind: 'zoom', w, home: true });
      else if (BROWSERS.includes(a) && /(^|\s)Meet\b|meet\.google/i.test(t)) found.push({ kind: 'meet', w });
    }
    return found.find((f) => !f.home) || found[0] || null;
  }

  async function micState() { const o = await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', VOL, 'mic']); const m = o.match(/mic ([01])/); return m ? m[1] === '1' : null; }
  async function micSet(muted) { const o = await run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', VOL, muted ? 'micmute' : 'micunmute']); const m = o.match(/mic ([01])/); if (!m) throw new Error('Could not change the microphone'); return m[1] === '1'; }

  // ---- focus timer
  function schedule() {
    clearTimeout(timer); timer = null;
    if (!S.run) return;
    const left = S.run.end - Date.now();
    if (left <= 0) return finish(true);
    timer = setTimeout(() => finish(true), Math.min(left, 2 ** 31 - 1));
  }
  async function finish(complete) {
    const r = S.run; if (!r) return;
    S.run = null; clearTimeout(timer);
    const mins = Math.round((Math.min(Date.now(), r.end) - r.start) / 60000);
    if (r.kind === 'focus' && mins >= 1) {
      const d = day(r.start); const e = S.log[d] || { mins: 0, rounds: 0 };
      e.mins += mins; if (complete) e.rounds += 1; S.log[d] = e;
      for (const k of Object.keys(S.log).sort().slice(0, -60)) delete S.log[k]; // keep two months
    }
    S.last = { kind: r.kind, at: Date.now(), complete, mins };
    save();
    // put back what the timer changed
    try { if (r.setDnd) await hub.call('dnd', 0); } catch { /* the helper restarted */ }
    try { if (r.setAwake) await hub.call('awake', 0); } catch { /* same */ }
    if (complete) broadcast({ t: 'focustimer', ev: 'done', kind: r.kind, mins });
  }
  async function start(kind, mins, opts) {
    if (S.run) await finish(false);
    mins = Math.max(1, Math.min(240, Math.round(Number(mins) || 25)));
    const st = await hub.call('dstate').catch(() => ({}));
    const r = { kind, mins, start: Date.now(), end: Date.now() + mins * 60000, setDnd: false, setAwake: false };
    if (kind === 'focus' && opts.dnd !== false && !st.dnd) { await hub.call('dnd', 1); r.setDnd = true; } // only undo what we turned on
    if (kind === 'focus' && opts.awake !== false && !st.awake) { await hub.call('awake', 1); r.setAwake = true; }
    S.run = r; S.last = null; save(); schedule();
  }
  schedule(); // after a restart: carry on, or wrap up a timer that ended while the agent was off

  function stats() {
    const week = [];
    for (let i = 6; i >= 0; i--) { const t = Date.now() - i * 86400000; week.push({ day: day(t), mins: S.log[day(t)]?.mins || 0 }); }
    return { today: S.log[day()] || { mins: 0, rounds: 0 }, week };
  }

  async function op(m) {
    switch (m.op) {
      case 'focusstate': {
        const [mic, cam, muted, mw, disp] = await Promise.all([liveUse('microphone'), liveUse('webcam'), micState(), meetingWin().catch(() => null), hub.call('dstate').catch(() => ({}))]);
        return {
          mic, cam, muted, disp: { dnd: !!disp.dnd, awake: !!disp.awake },
          app: mw ? { kind: mw.kind, name: LABEL[mw.kind], keys: Object.keys(KEYS[mw.kind]) } : null,
          run: S.run && { kind: S.run.kind, mins: S.run.mins, start: S.run.start, end: S.run.end }, last: S.last, now: Date.now(), ...stats(),
        };
      }
      case 'focusmic': return { muted: await micSet(!!m.muted) };
      case 'focuskey': { // a meeting action: focus the meeting window, then its shortcut
        const mw = await meetingWin(); if (!mw) throw new Error('No Teams, Zoom or Meet window is open');
        const keys = KEYS[mw.kind][m.key]; if (!keys) throw new Error(`${LABEL[mw.kind]} has no shortcut for that`);
        await hub.call('focus', mw.w.hwnd); await new Promise((r) => setTimeout(r, 200));
        for (const c of parseShortcut(keys)) await input.combo(c);
        return { app: LABEL[mw.kind] };
      }
      case 'focusstart': await start(m.kind === 'break' ? 'break' : 'focus', m.mins, m); return op({ op: 'focusstate' });
      case 'focusstop': await finish(false); return op({ op: 'focusstate' });
      case 'focusmore': if (S.run) { S.run.end += 5 * 60000; S.run.mins += 5; save(); schedule(); } return op({ op: 'focusstate' });
      default: throw new Error('Unknown focus action');
    }
  }
  return { op, micState, stop: () => clearTimeout(timer) };
}

module.exports = { createFocus, liveUse, nice };
