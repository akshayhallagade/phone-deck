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
function reg(key, deep = true) { // deep: values of every subkey; else just this key's subkeys and values
  return new Promise((res) => execFile('reg', ['query', key, ...(deep ? ['/s'] : [])], { windowsHide: true, maxBuffer: 16e6, timeout: 15000 }, (e, out) => {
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
  if (!root) return { games: [], downloads: [], root: '' };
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
      const hero = [path.join(cache, id, 'library_hero.jpg'), path.join(cache, `${id}_library_hero.jpg`)].find(exists);
      games.push({ id: 'steam:' + id, src: 'steam', name, dir: path.join(lib, 'steamapps', 'common', vdf(t, 'installdir')), cover, hero,
        coverUrl: `https://shared.steamstatic.com/store_item_assets/steam/apps/${id}/library_600x900.jpg`, played: +vdf(t, 'LastPlayed') * 1000 || 0, open: `steam://rungameid/${id}` });
    }
  }
  return { games, downloads, root };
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
  const pk = (await reg('HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages', false)).map((k) => k.key.split('\\').pop());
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

/** Games outside any store: each folder inside a "Games" folder at the top of a drive (X:\\Games\\Forza Horizon 6). */
const JUNK_EXE = /unins|setup|redist|dxsetup|crash|report|helper|install|update|launcher|easyanticheat|^eac|_be\.exe$|beservice|dotnet|oalinst|physx|cleanup|x360ce|language|changer|config|quicksfv|loader|uploader|server|unitycrash|vrmonitor/i;
function mainExe(dir) {
  let best = null; // shallowest, then biggest
  const walk = (d, depth) => {
    let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 3 && !/^(_?redist|_commonredist|directx|vcredist|support|tools?|nodvd|crack|online fix|__installer)$/i.test(e.name)) walk(p, depth + 1); continue; }
      if (!/\.exe$/i.test(e.name) || JUNK_EXE.test(e.name)) continue;
      let size = 0; try { size = fs.statSync(p).size; } catch { continue; }
      if (size < 1e6) continue;
      if (!best || depth < best.depth || (depth === best.depth && size > best.size)) best = { p, depth, size };
    }
  };
  walk(dir, 0); return best?.p;
}
const cleanName = (n) => n.replace(/\[[^\]]*\]|\([^)]*(edition|repack|v\d)[^)]*\)/gi, '').replace(/\s+/g, ' ').trim();
function folderGames() {
  const out = [];
  for (let c = 67; c <= 90; c++) {
    for (const top of ['Games', 'My Games'].map((n) => String.fromCharCode(c) + ':\\' + n)) {
      for (const g of dirs(top)) {
        const exe = mainExe(g); if (!exe) continue; // an unpacked installer or an empty folder
        const name = cleanName(path.basename(g)) || path.basename(g);
        out.push({ id: 'pc:' + g.toLowerCase(), src: 'pc', name, dir: g, exe });
      }
    }
  }
  return out;
}

/** The game stores installed on this PC, so the phone can open them. */
function launcherList(steamRoot) {
  const la = process.env.LOCALAPPDATA || ''; const pf = process.env['ProgramFiles'] || 'C:\\Program Files'; const px = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const first = (...f) => f.find(exists);
  const out = [];
  if (steamRoot) out.push({ name: 'Steam', open: 'steam://open/games' });
  const epicExe = first(path.join(la, 'Epic Games', 'Launcher', 'EpicGamesLauncher.exe'), path.join(px, 'Epic Games', 'Launcher', 'Portal', 'Binaries', 'Win64', 'EpicGamesLauncher.exe'));
  if (epicExe) out.push({ name: 'Epic', open: epicExe });
  if (fs.existsSync(path.join(la, 'Microsoft', 'WindowsApps', 'Microsoft.GamingApp_8wekyb3d8bbwe'))) out.push({ name: 'Xbox', open: 'shell:AppsFolder\\Microsoft.GamingApp_8wekyb3d8bbwe!Microsoft.Xbox.App' });
  const ea = first(path.join(pf, 'Electronic Arts', 'EA Desktop', 'EA Desktop', 'EADesktop.exe')); if (ea) out.push({ name: 'EA', open: ea });
  const gogx = first(path.join(px, 'GOG Galaxy', 'GalaxyClient.exe')); if (gogx) out.push({ name: 'GOG', open: gogx });
  const bn = first(path.join(px, 'Battle.net', 'Battle.net Launcher.exe')); if (bn) out.push({ name: 'Battle.net', open: bn });
  const riot = first('C:\\Riot Games\\Riot Client\\RiotClientServices.exe'); if (riot) out.push({ name: 'Riot', open: riot });
  return out;
}

const LAUNCHER = /GamingApp|Play Games\\Bootstrapper|EADesktop|\\Steam\.exe$|nvidia|EpicGamesLauncher|Battle\.net|GalaxyClient|RiotClient|Ubisoft|upc\.exe|Rockstar Games Launcher/i;
/** Your Start menu "Games" folder: games (an .exe or a link like Google Play Games) and the stores you pinned there. */
async function startFolder(startGames) {
  const st = await startGames().catch(() => null); if (!st) return { games: [], stores: [], failed: true };
  // every Google Play Games title in Start counts, pinned in the folder or not
  st.ids = [...st.ids, ...(st.apps || []).map((a) => a.id).filter((id) => /^googleplaygames:/i.test(id) && !st.ids.includes(id))];
  const byId = new Map((st.apps || []).map((a) => [a.id, a]));
  const games = []; const stores = [];
  for (const id of st.ids) {
    const a = byId.get(id); const name = a?.name || path.basename(id).replace(/\.exe$/i, '');
    if (LAUNCHER.test(id)) { stores.push({ name, icon: a?.icon, startId: id }); continue; }
    const isPath = /^[A-Za-z]:\\/.test(id);
    if (isPath && !exists(id)) continue; // shortcut left behind by a removed game
    const top = isPath && id.match(/^([A-Za-z]:\\(?:My )?Games\\[^\\]+)/i);
    games.push({ id: 'start:' + id.toLowerCase(), src: /^googleplaygames:/i.test(id) ? 'play games' : 'pc', name: top ? (cleanName(path.basename(top[1])) || name) : name,
      dir: isPath ? (top ? top[1] : path.dirname(id)) : undefined, startId: id, icon: a?.icon });
  }
  return { games, stores };
}

function createGames({ hub, input, parseShortcut, openTarget, dataDir, startGames, launchApp, micState, accounts }) {
  const coverKey = crypto.randomBytes(12).toString('hex'); // the phone gets this with the list; covers need it
  let lib = null; let libAt = 0; let downloads = []; let launchers = [];
  const file = path.join(dataDir, 'games.json');
  let P = (() => { try { return JSON.parse(read(file)) || {}; } catch { return {}; } })(); // { day, today: {id: secs}, last: {id: ms} }
  const save = () => fs.writeFile(file, JSON.stringify(P), () => {});

  // Steam games you own but haven't installed: Steam keeps art for every game in your library (appcache\librarycache\<id>).
  // Names come from Steam's public store page for each id, once (kept in games.json); DLC, tools and soundtracks are dropped.
  let owned = []; let steamRoot = '';
  function steamOwnedIds(root, installed) {
    if (!root) return [];
    let ents = []; try { ents = fs.readdirSync(path.join(root, 'appcache', 'librarycache')); } catch { return []; }
    const ids = new Set(ents.map((n) => (n.match(/^(\d+)/) || [])[1]).filter(Boolean));
    return [...ids].filter((id) => !installed.has('steam:' + id));
  }
  let namesBusy = false;
  async function steamNames() {
    if (namesBusy) return; namesBusy = true; P.steamApps = P.steamApps || {};
    try {
      for (const id of owned.filter((x) => !(x in P.steamApps))) {
        try {
          const r = await fetch(`https://store.steampowered.com/api/appdetails?appids=${id}&filters=basic`, { signal: AbortSignal.timeout(6000) });
          if (r.status === 429) break; // too many asks: carry on next scan
          const d = (await r.json())?.[id];
          P.steamApps[id] = d?.success ? { n: d.data.name, t: d.data.type } : { t: 'gone' };
        } catch { break; } // offline
        await new Promise((res) => setTimeout(res, 350));
      }
      save();
    } finally { namesBusy = false; }
  }
  // Connected accounts (settings › Game stores) win: Steam's official list is exact; Epic only comes this way.
  let epicOwned = []; let ownedBusy = false;
  async function refreshOwned(installed) {
    if (ownedBusy || !accounts) return; ownedBusy = true;
    try {
      const s = await accounts.owned('steam').catch(() => null);
      if (s?.length) { P.steamApps = P.steamApps || {}; for (const g of s) P.steamApps[g.id] = { n: g.name, t: 'game' }; owned = s.map((g) => g.id).filter((id) => !installed.has('steam:' + id)); save(); }
      const e = await accounts.owned('epic').catch(() => null) || [];
      epicOwned = e.filter((g) => !installed.has('epic:' + g.app)).map((g) => ({ id: 'epic:' + g.app, src: 'epic', name: g.n, coverUrl: g.cover,
        install: `com.epicgames.launcher://apps/${encodeURIComponent(`${g.ns}:${g.cat}:${g.app}`)}?action=install` }));
    } finally { ownedBusy = false; }
  }
  // games you add by hand in PC settings › Games (Xbox, EA, anything): { id, name, store, link }; and games you hid
  const manualList = () => (P.manual || []).map((g) => ({ id: g.id, src: g.store, name: g.name, install: g.link, manual: true }));
  const hidden = () => new Set(P.hidden || []);
  const ownedList = () => { const seen = new Set(); const hid = hidden(); return [...manualList(), ...steamOwnedList(), ...epicOwned].filter((g) => !hid.has(g.id)).filter((g) => { const k = norm(g.name); return !seen.has(k) && seen.add(k); }).sort((a, b) => a.name.localeCompare(b.name)); }; // same game in both stores: once (Steam's)
  const steamOwnedList = () => owned.filter((id) => P.steamApps?.[id]?.t === 'game' && !/benchmark|character creator|filmmaker|steamvr|dedicated server|\bsdk\b|demo$/i.test(P.steamApps[id].n)).map((id) => {
    const c = path.join(steamRoot, 'appcache', 'librarycache', id);
    return { id: 'steam:' + id, src: 'steam', name: P.steamApps[id].n, cover: [path.join(c, 'library_600x900.jpg'), path.join(steamRoot, 'appcache', 'librarycache', `${id}_library_600x900.jpg`)].find(exists),
      hero: [path.join(c, 'library_hero.jpg'), path.join(steamRoot, 'appcache', 'librarycache', `${id}_library_hero.jpg`)].find(exists), coverUrl: `https://shared.steamstatic.com/store_item_assets/steam/apps/${id}/library_600x900.jpg` };
  }).sort((a, b) => a.name.localeCompare(b.name));
  let pending = null; // one scan at a time: callers share it
  function list(fresh) {
    if (lib && !fresh && Date.now() - libAt < 60000) return Promise.resolve(lib);
    return pending || (pending = scan().finally(() => { pending = null; }));
  }
  async function scan() {
    {
      const [s, sf, ...rest] = await Promise.all([steam(), startFolder(startGames), gog(), xbox(), uninstallList()]);
      downloads = s.downloads;
      const seen = new Set();
      const inStart = new Set(sf.games.map((g) => (g.dir || '').toLowerCase()).filter(Boolean));
      lib = [...sf.games, ...s.games, ...epic(), ...rest.flat(), ...folderGames().filter((g) => !inStart.has(g.dir.toLowerCase()))].filter((g) => g.name && !seen.has(g.id) && seen.add(g.id));
      launchers = sf.stores.length ? sf.stores : launcherList(s.root); // your own pinned stores win
      findCovers(lib);
      if (sf.failed) libAt = Date.now() - 50000; // the Start list wasn't ready (PC busy): look again in 10 s, not in a minute
      steamRoot = s.root; if (!accounts?.status().steam.connected) { owned = steamOwnedIds(s.root, new Set(s.games.map((g) => g.id))); steamNames(); } refreshOwned(new Set(lib.map((g) => g.id)));
      if (!sf.failed) libAt = Date.now();
    }
    return lib;
  }
  /** Covers for games without one: Steam's store search by name, once per game (kept in games.json). */
  // ponytail: sends only the game's name to Steam's public search; a wrong match shows a wrong cover (rare for big games)
  let coverBusy = false;
  async function findCovers(games) {
    if (coverBusy) return; coverBusy = true; P.covers = P.covers || {};
    try {
      for (const g of games.filter((x) => !x.cover && !x.coverUrl && x.src !== 'play games' && !(x.name in P.covers))) {
        try { P.covers[g.name] = await steamSearch(g.name); } catch { break; } // offline: try again next scan
      }
      save();
    } finally { coverBusy = false; }
  }
  const norm = (t) => t.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  /** The Steam app id for a game name: the full name first, then with words dropped from the end ("... Legacy"). */
  async function steamSearch(name) {
    let words = norm(name.replace(/^nfs\b/i, 'Need for Speed').replace(/^gta\b/i, 'Grand Theft Auto')).split(' ');
    while (words.length >= 2) {
      const q = words.join(' ');
      const r = await fetch('https://store.steampowered.com/api/storesearch/?l=english&cc=us&term=' + encodeURIComponent(q), { signal: AbortSignal.timeout(6000) });
      const items = ((await r.json()).items || []).map((i) => ({ id: i.id, n: norm(i.name) }));
      const hit = items.find((i) => i.n === q) || items.find((i) => i.n.startsWith(q)); // never a loose match: a wrong cover is worse than none
      if (hit) return hit.id;
      words = words.slice(0, -1);
    }
    return 0;
  }
  const steamArt = (id, kind) => `https://shared.steamstatic.com/store_item_assets/steam/apps/${id}/${kind}.jpg`;
  let procs = []; let procsAt = 0;
  let titles = []; let wins = new Map(); // Google Play Games titles run inside its emulator: found by their window ("Clash of Clans - account")
  async function running() {
    if (Date.now() - procsAt > 4000) { [procs, titles] = await Promise.all([hub.call('procpaths').catch(() => []), hub.call('titles').catch(() => [])]); procs = procs || []; titles = titles || []; procsAt = Date.now(); }
    const games = await list();
    const out = new Map(); wins = new Map();
    for (const g of games.filter((x) => x.src === 'play games')) {
      const w = titles.find((t) => t.title === g.name || t.title.startsWith(g.name + ' - '));
      if (w) { out.set(g.id, []); wins.set(g.id, w.hwnd); }
    }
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
        const library = ownedList().map((g) => ({ id: g.id, src: g.src, name: g.name, cover: !!g.cover, hero: !!g.hero, coverUrl: g.coverUrl || (P.covers?.[g.name] ? steamArt(P.covers[g.name], 'library_600x900') : undefined) }));
        const hid = hidden();
        return { key: coverKey, library, launchers: launchers.map((l) => ({ name: l.name, icon: l.icon })), games: games.filter((g) => !hid.has(g.id)).map((g) => ({ id: g.id, src: g.src, name: g.name, cover: !!g.cover, hero: !!g.hero, icon: g.icon, coverUrl: g.coverUrl || (P.covers?.[g.name] ? steamArt(P.covers[g.name], 'library_600x900') : undefined), heroUrl: !g.hero && P.covers?.[g.name] ? steamArt(P.covers[g.name], 'library_hero') : undefined, last: Math.max(g.played || 0, P.last?.[g.id] || 0) })), today: P.day === day ? P.today : {} };
      }
      case 'gamesstate': {
        const [run, pads] = await Promise.all([running(), hub.call('pads').catch(() => [])]);
        // the mic only matters while something is playing (it's the card's mic button)
        const muted = run.size || m.playing ? await micState?.().catch(() => null) : undefined;
        await list(); const day = new Date().toDateString();
        // a fingerprint of the list: the phone fetches the list again only when this changes (a game installed or pinned)
        const stamp = crypto.createHash('md5').update(JSON.stringify([(lib || []).map((g) => g.id), launchers.map((l) => l.name), ownedList().length, P.hidden || []])).digest('hex').slice(0, 10);
        return { stamp, running: [...run.keys()], muted, downloads, pads, today: P.day === day ? P.today || {} : {} };
      }
      case 'gameplay': {
        const g = (await list()).find((x) => x.id === m.id); if (!g) throw new Error('That game is no longer installed');
        if (g.startId) await launchApp(g.startId);
        else if (g.open) await openTarget(g.open);
        else if (g.exe && exists(g.exe)) spawn(g.exe, g.args || [], { cwd: path.dirname(g.exe), detached: true, stdio: 'ignore' }).unref();
        else throw new Error("Can't find how to start it");
        P.last = P.last || {}; P.last[g.id] = Date.now(); save();
        return { ok: true };
      }
      case 'gamelauncher': { const l = launchers.find((x) => x.name === m.name); if (!l) throw new Error('Not installed'); if (l.startId) await launchApp(l.startId); else await openTarget(l.open); return { ok: true }; }
      case 'gameinstall': { // the store opens its own install window on the pc; nothing downloads until you confirm there
        const ep = [...epicOwned, ...manualList()].find((g) => g.id === m.id);
        if (ep) { if (!ep.install) throw new Error('No install link for this game: add one in PC settings › Games'); await openTarget(ep.install); return { ok: true }; }
        const id = String(m.id || '').replace(/^steam:/, ''); if (!/^\d+$/.test(id) || !owned.includes(id)) throw new Error('Not in your Steam library');
        await openTarget(`steam://install/${id}`); return { ok: true };
      }
      case 'gameclose': { // the phone asked first
        const pids = (await running()).get(m.id); if (!pids) throw new Error('It is not running');
        if (wins.has(m.id)) { await hub.call('close', wins.get(m.id)); procsAt = 0; return { ok: true }; } // its window closes; the emulator stays for the next game
        for (const pid of pids) execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
        procsAt = 0; return { ok: true };
      }
      // Game Bar's "record that": saves the last 30 s (needs background recording on in Game Bar settings)
      case 'gameclip': {
        // Game Bar keeps the last 30 s only when "record what happened" is on; otherwise say so instead of pressing keys for nothing
        const on = await new Promise((res) => execFile('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', '/v', 'HistoricalCaptureEnabled'], { windowsHide: true, timeout: 5000 }, (e, out) => res(/0x1\b/.test(String(out || '')))));
        if (!on) { if (m.setup) await openTarget('ms-settings:gaming-gamedvr'); return { ok: false, needsSetup: true }; }
        for (const c of parseShortcut('win+alt+g')) await input.combo(c); return { ok: true };
      }
      case 'gamesnap': for (const c of parseShortcut('win+printscreen')) await input.combo(c); return { ok: true }; // Pictures\Screenshots
    }
  }
  /** The cover picture, for /api/cover?id=..&k=.. (only files from the list, only with the key). */
  async function cover(id, key, kind) {
    if (key !== coverKey) return null;
    const g = (await list()).find((x) => x.id === id) || steamOwnedList().find((x) => x.id === id);
    return (kind === 'hero' ? g?.hero : g?.cover) || null;
  }
  /** PC settings › Games: everything Phone Deck knows, and hand edits. */
  const STORES_OK = /^(https?:\/\/|steam:\/\/|com\.epicgames\.launcher:\/\/|ms-windows-store:|msxbox:|xbox:|origin2?:\/\/|eadm?:\/\/|uplay:\/\/|goggalaxy:\/\/|battlenet:\/\/|googleplaygames:\/\/)/i;
  async function db() {
    const games = await list(); const hid = hidden();
    const row = (g, kind) => ({ id: g.id, name: g.name, src: g.src, kind, manual: !!g.manual, hidden: hid.has(g.id), link: g.manual ? g.install || '' : undefined });
    const seen = new Set();
    return { installed: games.map((g) => row(g, 'installed')),
      library: [...manualList(), ...steamOwnedList(), ...epicOwned].filter((g) => !seen.has(g.id) && seen.add(g.id)).map((g) => row(g, 'library')).sort((a, b) => a.name.localeCompare(b.name)) };
  }
  function edit(b) {
    if (b.add) {
      const name = String(b.add.name || '').trim().slice(0, 80); const store = String(b.add.store || 'other').trim().toLowerCase().slice(0, 24); const link = String(b.add.link || '').trim().slice(0, 500);
      if (!name) throw new Error('Give the game a name');
      if (link && !STORES_OK.test(link)) throw new Error('The link must be a web address (https://…) or a store link (like steam:// or ms-windows-store:)');
      P.manual = P.manual || []; P.manual.push({ id: 'manual:' + crypto.randomBytes(5).toString('hex'), name, store, link }); save(); findCovers(manualList()); return { ok: true };
    }
    if (b.remove) { P.manual = (P.manual || []).filter((g) => g.id !== b.remove); save(); return { ok: true }; }
    if (b.hide) { const h = hidden(); if (b.on) h.add(b.hide); else h.delete(b.hide); P.hidden = [...h]; save(); return { ok: true }; }
    throw new Error('Nothing to do');
  }
  return { op, tick, cover, db, edit, steamRoot: () => steamRoot, refresh: () => { libAt = 0; } };
}

module.exports = { createGames, steam, reg };
