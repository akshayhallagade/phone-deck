// Docker page: containers (grouped by compose project), live CPU/memory, start/stop/restart, logs, a shell on the PC,
// images, disk use and clean-up. Everything goes through the docker command line.
const { execFile } = require('child_process');
const fs = require('fs');

const DOCKER = fs.existsSync('C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe') ? 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe' : 'docker';
const DESKTOP = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe';
const dk = (args, ms = 20000) => new Promise((res, rej) => execFile(DOCKER, args, { windowsHide: true, timeout: ms, maxBuffer: 16 << 20 }, (e, out, err) => (e ? rej(new Error(String(err || e.message).trim().split(/\r?\n/).pop() || 'docker failed')) : res(String(out)))));
const lines = (s) => s.split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const label = (labels, k) => (String(labels || '').split(',').find((x) => x.startsWith(k + '=')) || '').slice(k.length + 1);
const safeId = (s) => { s = String(s || ''); if (!/^[a-zA-Z0-9][\w.-]{0,127}$/.test(s)) throw new Error('Bad name'); return s; }; // names/ids only, never options

function createDocker({ runInTerminal }) {
  let stats = { at: 0, map: {}, busy: false };
  const statsRefresh = () => { // `docker stats` takes ~2 s: refresh in the background, at most every 4 s
    if (stats.busy || Date.now() - stats.at < 4000) return;
    stats.busy = true;
    dk(['stats', '--no-stream', '--format', '{{json .}}'], 15000).then((o) => {
      const map = {}; for (const s of lines(o)) map[s.ID] = { cpu: parseFloat(s.CPUPerc) || 0, mem: s.MemUsage.split(' / ')[0], memPct: parseFloat(s.MemPerc) || 0 };
      stats = { at: Date.now(), map, busy: false };
    }, () => { stats.busy = false; stats.at = Date.now(); });
  };

  async function state() {
    let ps;
    try { ps = lines(await dk(['ps', '-a', '--format', '{{json .}}'], 10000)); }
    catch (e) { return { running: false, error: /daemon|pipe|connect/i.test(e.message) ? 'Docker Desktop is not running' : e.message }; }
    statsRefresh();
    const containers = ps.map((c) => ({
      id: c.ID, name: c.Names, image: c.Image, state: c.State, status: c.Status, created: c.RunningFor,
      project: label(c.Labels, 'com.docker.compose.project'), workdir: label(c.Labels, 'com.docker.compose.project.working_dir'), service: label(c.Labels, 'com.docker.compose.service'),
      ports: [...new Set((c.Ports.match(/:(\d+)->(\d+)\/tcp/g) || []).map((p) => { const m = p.match(/:(\d+)->(\d+)/); return `${m[1]}:${m[2]}`; }))],
      ...(stats.map[c.ID] || {}),
    }));
    return { running: true, containers };
  }

  async function op(m) {
    switch (m.op) {
      case 'dockerstate': return state();
      case 'dockerdo': { // start / stop / restart one container
        if (!['start', 'stop', 'restart'].includes(m.what)) throw new Error('Unknown docker action');
        await dk([m.what, safeId(m.id)], 60000); stats.at = 0; return state();
      }
      case 'dockerproject': { // start or stop every container of a compose project
        if (!['start', 'stop'].includes(m.what)) throw new Error('Unknown docker action');
        const p = safeId(m.project);
        const ids = (await state()).containers.filter((c) => c.project === p).map((c) => c.id);
        if (!ids.length) throw new Error('No containers in that project');
        await dk([m.what, ...ids], 120000); stats.at = 0; return state();
      }
      case 'dockerlogs': { // the last lines, with timestamps; the phone asks again for new ones
        const out = await new Promise((res) => execFile(DOCKER, ['logs', '--tail', String(Math.min(500, Number(m.tail) || 200)), '--timestamps', safeId(m.id)], { windowsHide: true, timeout: 15000, maxBuffer: 8 << 20 }, (e, o, er) => res(String(o) + String(er)))); // logs come on both streams
        return { lines: out.split(/\r?\n/).filter(Boolean).sort().slice(-500) };
      }
      case 'dockershell': { // a terminal on the PC, inside the container
        const id = safeId(m.id);
        runInTerminal(`"${DOCKER}" exec -it ${id} sh -c "command -v bash >/dev/null && exec bash || exec sh"`, process.env.USERPROFILE, require('path').join(process.env.APPDATA || '.', 'PhoneDeck'));
        return { ok: true };
      }
      case 'dockerimages': {
        const [im, df] = await Promise.all([dk(['images', '--format', '{{json .}}']), dk(['system', 'df', '--format', '{{json .}}'])]);
        const used = new Set((await state()).containers?.map((c) => c.image) || []);
        return {
          images: lines(im).map((i) => ({ id: i.ID, repo: i.Repository, tag: i.Tag, size: i.Size, created: i.CreatedSince, used: used.has(`${i.Repository}:${i.Tag}`) || used.has(i.Repository) || used.has(i.ID) })),
          disk: lines(df).map((d) => ({ type: d.Type, size: d.Size, free: d.Reclaimable, count: d.TotalCount, active: d.Active })),
        };
      }
      case 'dockerrmi': await dk(['rmi', safeId(m.id)], 60000); return op({ op: 'dockerimages' }); // never forced: an image in use stays
      case 'dockerprune': { // stopped containers, unused networks, dangling images, build cache. Not volumes (your data).
        const a = await dk(['system', 'prune', '-f'], 300000); const b = await dk(['builder', 'prune', '-f'], 300000);
        const freed = [a, b].map((s) => (s.match(/Total reclaimed space:\s*(.+)/) || [])[1]).filter(Boolean).join(' + ');
        return { freed: freed || '0B', ...(await op({ op: 'dockerimages' })) };
      }
      case 'dockerdesktop': {
        if (m.what === 'start') { execFile(DESKTOP, [], { windowsHide: false, detached: true }).unref?.(); return { ok: true }; }
        if (m.what === 'stop') { await dk(['desktop', 'stop'], 120000); return { ok: true }; }
        throw new Error('Unknown docker action');
      }
      default: throw new Error('Unknown docker action');
    }
  }
  return { op };
}

module.exports = { createDocker, safeId };
