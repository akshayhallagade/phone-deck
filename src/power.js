// Power page: sleep / restart / shut down / sign out / lock / hibernate, "do it in N minutes" timers,
// battery (level, health from Windows' battery report, a 24-hour history) and the Windows power mode.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const FILE = path.join(require('./store').dataDir, 'power.json'); // PHONEDECK_DATA aware, like every other data file
const run = (cmd, args, ms = 15000) => new Promise((res) => execFile(cmd, args, { windowsHide: true, timeout: ms, maxBuffer: 4 << 20 }, (e, out) => res(e ? '' : String(out))));
const ps = (cmd) => run('powershell', ['-NoProfile', '-Command', cmd]);

/** Windows 11 power modes (the "power mode" box in Settings). */
const MODES = { saver: '961cc777-2547-4f9d-8174-7d86181b8a7a', balanced: '00000000-0000-0000-0000-000000000000', best: 'ded574b5-45a0-4f42-8737-46345c09c238' };
const MODE_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Power\\User\\PowerSchemes';

/** What each button does on Windows. */
const ACTIONS = {
  sleep: () => ps("Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"),
  hibernate: () => run('shutdown', ['/h']),
  restart: () => run('shutdown', ['/r', '/t', '0']),
  shutdown: () => run('shutdown', ['/s', '/t', '0']),
  signout: () => run('shutdown', ['/l']),
  lock: () => run('rundll32.exe', ['user32.dll,LockWorkStation']),
};

function createPower({ broadcast }) {
  let S = { timer: null, hist: [], health: null };
  try { S = { ...S, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first time */ }
  const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(S)); } catch { /* keep going */ } };
  let t = null; let canHibernate = null;

  async function battery() {
    const o = await ps('$b = Get-CimInstance Win32_Battery | Select -First 1; if ($b) { "$($b.EstimatedChargeRemaining) $($b.BatteryStatus) $($b.EstimatedRunTime)" }');
    const [pct, st, left] = o.trim().split(/\s+/).map(Number);
    if (!(pct >= 0)) return null;
    // BatteryStatus 2 = on the charger; EstimatedRunTime is minutes, and a huge number while charging
    return { pct, ac: st === 2 || st >= 6, left: left > 0 && left < 6000 ? left : null };
  }
  async function health() { // from Windows' battery report, once a day
    if (S.health && Date.now() - S.health.at < 86400000) return S.health;
    const out = path.join(os.tmpdir(), 'phonedeck-battery.xml');
    await run('powercfg', ['/batteryreport', '/xml', '/output', out], 30000);
    let x = ''; try { x = fs.readFileSync(out, 'utf8'); fs.unlinkSync(out); } catch { return S.health; }
    const n = (tag) => Number((x.match(new RegExp(`<${tag}>(\\d+)`)) || [])[1]);
    const design = n('DesignCapacity'); const full = n('FullChargeCapacity');
    if (!design || !full) return S.health;
    S.health = { at: Date.now(), pct: Math.round(full / design * 100), cycles: n('CycleCount') || null, design, full }; save();
    return S.health;
  }
  // battery level every 5 minutes, kept for a day, for the chart
  async function sample() { const b = await battery().catch(() => null); if (!b) return; S.hist.push([Date.now(), b.pct, b.ac ? 1 : 0]); S.hist = S.hist.filter((h) => Date.now() - h[0] < 86400000); save(); }
  const sampler = setInterval(sample, 5 * 60000); sample();

  async function mode(ac) {
    const o = await run('reg', ['query', MODE_KEY, '/v', ac ? 'ActiveOverlayAcPowerScheme' : 'ActiveOverlayDcPowerScheme']);
    const g = ((o.match(/REG_SZ\s+([0-9a-f-]{36})/i) || [])[1] || MODES.balanced).toLowerCase();
    return Object.keys(MODES).find((k) => MODES[k] === g) || 'balanced';
  }

  // "shut down in 30 min": the agent keeps the timer (saved, so it survives a restart of the agent)
  function schedule() {
    clearTimeout(t); t = null;
    if (!S.timer) return;
    const left = S.timer.at - Date.now();
    if (left < -60000) { S.timer = null; save(); return; } // missed while the agent was off: don't surprise anyone
    t = setTimeout(() => { const what = S.timer.what; S.timer = null; save(); broadcast({ t: 'power', ev: 'now', what }); setTimeout(() => ACTIONS[what](), 1500); }, Math.max(0, left));
  }
  schedule();

  async function op(m) {
    switch (m.op) {
      case 'powerstate': {
        const b = await battery();
        if (canHibernate === null) canHibernate = /Hibernate/.test((await run('powercfg', ['/a'])).split(/not available/i)[0]);
        return { bat: b, health: b ? await health() : null, hist: S.hist, mode: await mode(b ? b.ac : true), timer: S.timer, hibernate: canHibernate, now: Date.now() };
      }
      case 'powerdo': {
        const fn = ACTIONS[m.what]; if (!fn) throw new Error('Unknown power action');
        setTimeout(() => fn(), 800); // answer the phone first
        return { ok: true };
      }
      case 'powertimer': {
        if (!['sleep', 'shutdown', 'hibernate', 'restart'].includes(m.what)) throw new Error('Unknown power action');
        const mins = Math.round(Number(m.mins)); if (!(mins >= 1 && mins <= 24 * 60)) throw new Error('1 minute to 24 hours');
        S.timer = { what: m.what, at: Date.now() + mins * 60000, mins }; save(); schedule();
        return op({ op: 'powerstate' });
      }
      case 'powercancel': S.timer = null; save(); schedule(); return op({ op: 'powerstate' });
      case 'powermode': {
        const g = MODES[m.mode]; if (!g) throw new Error('Unknown power mode');
        await run('powercfg', ['/overlaysetactive', g]);
        return op({ op: 'powerstate' });
      }
      default: throw new Error('Unknown power action');
    }
  }
  return { op, stop: () => { clearTimeout(t); clearInterval(sampler); } };
}

module.exports = { createPower };
