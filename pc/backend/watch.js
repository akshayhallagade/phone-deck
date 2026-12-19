// Things happening on the PC that the phone reacts to, even when the app isn't in front:
//   meet  — the mic or camera turned on/off (any app)          → phone opens the meeting console
//   share — a screen share started/stopped (Zoom, Teams, Meet) → phone shows "you're sharing" + stop
//   jobs  — package installs / builds running, and when one ends → chip on the phone + a buzz
//   dl    — a download finished in the Downloads folder          → toast: open, show in folder, to phone
// Each arrives on the phone as { t: 'pcev', ev, ... }. Runs only while a phone is connected.
const fs = require('fs');
const path = require('path');
const os = require('os');

// window titles that mean "you are sharing your screen"
const SHARE = [
  [/is sharing your screen|is sharing a window|is sharing this tab/i, 'meet'], // Chrome / Edge share bar (Google Meet and other web calls)
  [/^Zoom Sharing Frame$|You are screen sharing|^Sharing Frame Window$/i, 'zoom'],
  [/Sharing control bar|^Screen sharing toolbar/i, 'teams'],
];
const JOB_NAME = (cmd) => {
  if (/compose/i.test(cmd)) return 'docker compose build';
  if (/docker(\.exe)?"?\s+build/i.test(cmd)) return 'docker build';
  const pm = /pnpm/i.test(cmd) ? 'pnpm' : /yarn/i.test(cmd) ? 'yarn' : /bun/i.test(cmd) ? 'bun' : 'npm';
  if (/\s(install|ci|i|add)(\s|$)/.test(cmd)) return pm + ' install';
  const tool = (cmd.match(/(vite|next|webpack|tsc|nest|turbo|react-scripts|ng|nuxt|astro)[^\\/\s"]*["\s]+build/i) || [])[1];
  return (tool || pm) + ' build';
};
const JOB_DIR = (cmd) => { const m = cmd.match(/([A-Za-z]:\\[^"]*?)\\node_modules\\/); return m ? path.basename(m[1]) : ''; };

function createWatch({ hub, input, parseShortcut, liveUse, broadcast, phones, games }) {
  let meet = null; let share = null; const jobs = new Map(); let timer = null; let tick = 0;
  const send = (ev, d) => broadcast({ t: 'pcev', ev, ...d });

  let busy = false; // a slow round (busy PC) is skipped, never stacked
  async function step() {
    if (busy) return; busy = true;
    try { await round(); } finally { busy = false; }
  }
  async function round() {
    tick++;
    try {
      const [mic, cam] = await Promise.all([liveUse('microphone'), liveUse('webcam')]);
      const apps = [...new Set([...mic, ...cam].map((x) => x.name))];
      const on = apps.length > 0;
      if (on !== !!meet) { meet = on ? { apps, mic: mic.length > 0, cam: cam.length > 0 } : null; send('meet', { on, apps, mic: mic.length > 0, cam: cam.length > 0 }); }
      // share bars only matter in a call: look for them while the mic or camera is on (and once more after)
      if (on || share) {
        const titles = (await hub.call('titles')) || []; // hub.call hands back parsed JSON
        let found = null;
        for (const w of titles) { const k = SHARE.find(([re]) => re.test(w.title)); if (k) { found = { kind: k[1], hwnd: w.hwnd, title: w.title }; break; } }
        if (!!found !== !!share) { share = found; send('share', { on: !!found, kind: found?.kind || '' }); }
      }
    } catch { /* helper restarting */ }
    if (tick % 2 === 0) { // every 6 s: installs and builds, play time
      games?.tick(6).catch(() => {});
      try {
        const now = (await hub.call('jobs')) || [];
        const seen = new Set();
        for (const j of [].concat(now)) {
          seen.add(j.pid);
          if (!jobs.has(j.pid)) { jobs.set(j.pid, { pid: j.pid, name: JOB_NAME(j.cmd), dir: JOB_DIR(j.cmd), start: j.start }); send('jobs', { list: [...jobs.values()] }); }
        }
        for (const [pid, j] of jobs) if (!seen.has(pid)) { jobs.delete(pid); send('jobs', { list: [...jobs.values()], done: { ...j, ms: Date.now() - j.start } }); }
      } catch { /* none */ }
    }
  }

  // Downloads folder: a new file that isn't a partial one (.crdownload, .part, .tmp)
  const dlDir = path.join(os.homedir(), 'Downloads'); const dlSeen = new Map(); let dlWatch = null;
  function watchDownloads() {
    try {
      dlWatch = fs.watch(dlDir, (type, name) => {
        if (!name || /\.(crdownload|part|tmp|download)$|^~\$|^\./i.test(name)) return;
        const p = path.join(dlDir, name);
        clearTimeout(dlSeen.get(name));
        dlSeen.set(name, setTimeout(() => { // settle: the browser renames the partial file at the end
          dlSeen.delete(name);
          fs.stat(p, (e, st) => { if (!e && st.isFile() && Date.now() - st.mtimeMs < 60000 && st.size > 0) send('dl', { path: p, name, size: st.size }); });
        }, 1500));
      });
    } catch { /* no Downloads folder */ }
  }

  function update() { // start while a phone is connected, stop when none is
    const want = phones() > 0;
    if (want && !timer) { timer = setInterval(step, 3000); step(); watchDownloads(); }
    if (!want && timer) { clearInterval(timer); timer = null; dlWatch?.close(); dlWatch = null; }
  }
  /** What a phone that just connected should know. */
  const now = () => ({ meet: meet ? { on: true, ...meet } : { on: false }, share: share ? { on: true, kind: share.kind } : { on: false }, jobs: [...jobs.values()] });
  /** Stop sharing: the meeting app's own shortcut (Zoom, Teams); for a web call, the share bar's Stop button has focus. */
  async function stopShare() {
    if (!share) throw new Error('Not sharing');
    const keys = { zoom: 'alt+s', teams: 'ctrl+shift+e', meet: 'enter' }[share.kind];
    await hub.call('focus', share.hwnd); await new Promise((r) => setTimeout(r, 200));
    for (const c of parseShortcut(keys)) await input.combo(c);
    return { ok: true, kind: share.kind };
  }
  return { update, now, stopShare };
}

module.exports = { createWatch, JOB_NAME };
