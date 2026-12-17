// The games installed on this PC (Steam, Epic, Xbox, GOG, EA, Battle.net, Riot), which are running,
// Steam downloads, controller battery and play time today. Read from each launcher's own files and the registry.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const dirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name)); } catch { return []; } };
const vdf = (t, k) => (t.match(new RegExp(`"${k}"\\s+"([^"]*)"`, 'i')) || [])[1] || '';
const exists = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };

/** `reg query <key> /s` as [{ key, v: { name: value } }]. */
function reg(key) {
  return new Promise((res) => execFile('reg', ['query', key, '/s'], { windowsHide: true, maxBuffer: 16e6 }, (e, out) => {
    const list = []; let cur = null;
    for (const line of String(out || '').split(/\r?\n/)) {
      if (/^HKEY_/.test(line)) { cur = { key: line.trim(), v: {} }; list.push(cur); continue; }
      const m = cur && line.match(/^\s{4}(.+?)\s{4}REG_\w+\s{4}(.*)$/); if (m) cur.v[m[1]] = m[2];
    }
    res(list);
  }));
}
const UNINSTALL = ['HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'];

async function steam(root) {
  root = root || ((await reg('HKCU\\Software\\Valve\\Steam')).find((k) => /Valve\\Steam$/i.test(k.key))?.v.SteamPath || '').replace(/\//g, '\\');
  if (!root) return { games: [], downloads: [] };
  const libs = [...new Set([root, ...[...read(path.join(root, 'steamapps', 'libraryfolders.vdf')).matchAll(/"path"\s+"([^"]+)"/g)].map((m) => m[1].replace(/\\\\/g, '\\'))])];
  const games = []; const downloads = [];
  for (const lib of libs) {
    let files = []; try { files = fs.readdirSync(path.join(lib, 'steamapps')).filter((f) => /^appmanifest_\d+\.acf$/.test(f)); } catch { continue; }
    for (const f of files) {
      const t = read(path.join(lib, 'steamapps', f)); const id = vdf(t, 'appid'); const name = vdf(t, 'name');
      if (!id || /redistributable|steamworks|proton|steam linux runtime|steamvr|dedicated server/i.test(name)) continue;
      const total = +vdf(t, 'BytesToDownload'); const done = +vdf(t, 'BytesDownloaded');
      if (total > 0 && done < total) downloads.push({ name, done, total });
      const cache = path.join(root, 'appcache', 'librarycache');
      const cover = [path.join(cache, id, 'library_600x900.jpg'), path.join(cache, `${id}_library_600x900.jpg`)].find(exists);
      games.push({ id: 'steam:' + id, src: 'steam', name, dir: path.join(lib, 'steamapps', 'common', vdf(t, 'installdir')), cover,
        coverUrl: `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/library_600x900.jpg`, played: +vdf(t, 'LastPlayed') * 1000 || 0, open: `steam://rungameid/${id}` });
    }
  }
  return { games, downloads };
}

function epic() {
  const d = 'C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests'; let files = [];
  try { files = fs.readdirSync(d).filter((f) => f.endsWith('.item')); } catch { return []; }
  return files.map((f) => { try { return JSON.parse(read(path.join(d, f))); } catch { return null; } })
    .filter((j) => j && j.LaunchExecutable && !(j.AppCategories || []).includes('plugins'))
    .map((j) => ({ id: 'epic:' + j.AppName, src: 'epic', name: j.DisplayName, dir: j.InstallLocation, open: `com.epicgames.launcher://apps/${j.CatalogNamespace}%3A${j.CatalogItemId}%3A${j.AppName}?action=launch&silent=true` }));
}

async function gog() {
  return (await reg('HKLM\\SOFTWARE\\WOW6432Node\\GOG.com\\Games')).filter((k) => k.v.gameName && k.v.exe)
    .map((k) => ({ id: 'gog:' + (k.v.gameID || k.v.gameName), src: 'gog', name: k.v.gameName, dir: k.v.path, exe: k.v.exe }));
}

async function xbox() {
  const pk = (await reg('HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages')).map((k) => k.key.split('\\').pop());
  const out = [];
  for (let c = 67; c <= 90; c++) {
    for (const g of dirs(String.fromCharCode(c) + ':\\XboxGames')) {
      const content = path.join(g, 'Content'); const x = read(path.join(content, 'MicrosoftGame.config'));
      const ident = (x.match(/<Identity[^>]*\sName="([^"]+)"/) || [])[1]; if (!ident) continue;
      const appId = (x.match(/<Executable[^>]*\sId="([^"]+)"/) || [])[1] || 'Game';
      const name = (x.match(/DefaultDisplayName="([^"]+)"/) || [])[1] || path.basename(g);
      const full = pk.find((p) => p.startsWith(ident + '_')); // Name_version_arch__hash → family Name_hash
      const logo = (x.match(/(?:Square480x480Logo|Square150x150Logo|StoreLogo)="([^"]+)"/) || [])[1];
      out.push({ id: 'xbox:' + ident, src: 'xbox', name, dir: content, cover: logo && exists(path.join(content, logo)) ? path.join(content, logo) : undefined,
        open: full ? `shell:AppsFolder\\${ident}_${full.split('_').pop()}!${appId}` : undefined, exe: full ? undefined : path.join(content, (x.match(/<Executable[^>]*\sName="([^"]+)"/) || [])[1] || '') });
    }
  }
  return out;
}

/** EA, Battle.net and Riot games: from the Windows "installed apps" list. */
async function uninstallList() {
  const all = (await Promise.all(UNINSTALL.map(reg))).flat().map((k) => k.v).filter((v) => v.DisplayName);
  const icon = (v) => { const p = (v.DisplayIcon || '').replace(/^"|"?,-?\d+$|"$/g, ''); return /\.exe$/i.test(p) && !/unins|uninstall|installer/i.test(p) ? p : ''; };
  const out = [];
  const bnet = all.find((v) => /^Battle\.net$/i.test(v.DisplayName))?.InstallLocation;
  for (const v of all) {
    const dir = (v.InstallLocation || '').replace(/^"|"$/g, '');
    const riot = (v.UninstallString || '').match(/"([^"]*RiotClientServices\.exe)"\s+--uninstall-product=(\S+)\s+--uninstall-patchline=(\S+)/i);
    if (riot) { out.push({ id: 'riot:' + riot[2], src: 'riot', name: v.DisplayName, dir, exe: riot[1], args: [`--launch-product=${riot[2]}`, `--launch-patchline=${riot[3]}`] }); continue; }
    if (/Blizzard/i.test(v.Publisher) && !/^Battle\.net$/i.test(v.DisplayName)) {
      const uid = (v.UninstallString || '').match(/--uid=(\S+)/i)?.[1];
      out.push({ id: 'bnet:' + (uid || v.DisplayName), src: 'battle.net', name: v.DisplayName, dir, ...(uid && bnet ? { exe: path.join(bnet, 'Battle.net.exe'), args: [`--exec=launch_uid ${uid}`] } : { exe: icon(v) }) });
      continue;
    }
    if (/Electronic Arts/i.test(v.Publisher) && !/^EA app$|^Origin$/i.test(v.DisplayName) && dir) out.push({ id: 'ea:' + v.DisplayName, src: 'ea', name: v.DisplayName, dir, exe: icon(v) });
  }
  return out;
}

function createGames({ hub, input, parseShortcut, openTarget, dataDir }) {
  const coverKey = crypto.randomBytes(12).toString('hex'); // the phone gets this with the list; covers need it
  let lib = null; let libAt = 0; let downloads = [];
  const file = path.join(dataDir, 'games.json');
  let P = (() => { try { return JSON.parse(read(file)) || {}; } catch { return {}; } })(); // { day, today: {id: secs}, last: {id: ms} }
  const save = () => fs.writeFile(file, JSON.stringify(P), () => {});

  async function list(fresh) {
    if (!lib || fresh || Date.now() - libAt > 60000) {
      const [s, ...rest] = await Promise.all([steam(), gog(), xbox(), uninstallList()]);
      downloads = s.downloads;
      const seen = new Set();
      lib = [...s.games, ...epic(), ...rest.flat()].filter((g) => g.name && !seen.has(g.id) && seen.add(g.id));
      libAt = Date.now();
    }
    return lib;
  }
  let procs = []; let procsAt = 0;
  async function running() {
    if (Date.now() - procsAt > 4000) { procs = (await hub.call('procpaths').catch(() => [])) || []; procsAt = Date.now(); }
    const games = await list();
    const out = new Map();
    for (const p of procs) {
      const g = games.find((x) => x.dir && p.path.toLowerCase().startsWith(x.dir.toLowerCase().replace(/\\?$/, '\\')));
      if (g) (out.get(g.id) || out.set(g.id, []).get(g.id)).push(p.pid);
    }
    return out;
  }
  /** Every few seconds while a phone is connected: add play time for running games. */
  // ponytail: only counts while a phone is connected (the watcher only runs then); a Windows-side timer if that matters
  async function tick(secs) {
    const run = await running(); if (!run.size) return;
    const day = new Date().toDateString(); if (P.day !== day) { P.day = day; P.today = {}; }
    P.today = P.today || {}; P.last = P.last || {};
    for (const id of run.keys()) { P.today[id] = (P.today[id] || 0) + secs; P.last[id] = Date.now(); }
    save();
  }

  async function op(m) {
    switch (m.op) {
      case 'gameslist': {
        const games = await list(!!m.fresh); const day = new Date().toDateString();
        return { key: coverKey, games: games.map((g) => ({ id: g.id, src: g.src, name: g.name, cover: !!g.cover, coverUrl: g.coverUrl, last: Math.max(g.played || 0, P.last?.[g.id] || 0) })), today: P.day === day ? P.today : {} };
      }
      case 'gamesstate': {
        const [run, pads] = await Promise.all([running(), hub.call('pads').catch(() => [])]);
        await list(); const day = new Date().toDateString();
        return { running: [...run.keys()], downloads, pads, today: P.day === day ? P.today || {} : {} };
      }
      case 'gameplay': {
        const g = (await list()).find((x) => x.id === m.id); if (!g) throw new Error('That game is no longer installed');
        if (g.open) await openTarget(g.open);
        else if (g.exe && exists(g.exe)) spawn(g.exe, g.args || [], { cwd: path.dirname(g.exe), detached: true, stdio: 'ignore' }).unref();
        else throw new Error("Can't find how to start it");
        P.last = P.last || {}; P.last[g.id] = Date.now(); save();
        return { ok: true };
      }
      case 'gameclose': { // the phone asked first
        const pids = (await running()).get(m.id); if (!pids) throw new Error('It is not running');
        for (const pid of pids) execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
        procsAt = 0; return { ok: true };
      }
      // Game Bar's "record that": saves the last 30 s (needs background recording on in Game Bar settings)
      case 'gameclip': for (const c of parseShortcut('win+alt+g')) await input.combo(c); return { ok: true };
      case 'gamesnap': for (const c of parseShortcut('win+printscreen')) await input.combo(c); return { ok: true }; // Pictures\Screenshots
    }
  }
  /** The cover picture, for /api/cover?id=..&k=.. (only files from the list, only with the key). */
  async function cover(id, key) {
    if (key !== coverKey) return null;
    return (await list()).find((g) => g.id === id)?.cover || null;
  }
  return { op, tick, cover };
}

module.exports = { createGames, steam, reg };
