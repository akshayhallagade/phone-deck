// Dev page: the project open in VS Code on the PC. Its folder comes from the VS Code window title
// ("file.ts - my-app - Visual Studio Code") matched against the folders VS Code remembers (its storage.json).
// Shows git status, the package.json scripts (run one in a terminal on the PC) and the Docker containers of that folder.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const git = (dir, args) => new Promise((res) => execFile('git', ['-C', dir, ...args], { windowsHide: true, timeout: 8000 }, (e, out) => res(e ? null : out)));

/** Every folder VS Code (or Insiders / Cursor) remembers, as Windows paths. */
function knownFolders() {
  const out = new Set();
  for (const app of ['Code', 'Code - Insiders', 'Cursor']) {
    const user = path.join(process.env.APPDATA || '', app, 'User');
    // storage.json (open windows) + workspaceStorage/*/workspace.json (every folder ever opened)
    let txt = '';
    try { txt = fs.readFileSync(path.join(user, 'globalStorage', 'storage.json'), 'utf8'); } catch { /* none */ }
    try { for (const d of fs.readdirSync(path.join(user, 'workspaceStorage'))) { try { txt += fs.readFileSync(path.join(user, 'workspaceStorage', d, 'workspace.json'), 'utf8'); } catch { /* no folder */ } } } catch { /* none */ }
    for (const m of txt.matchAll(/"file:\/\/\/([^"]+)"/g)) {
      try { out.add(path.normalize(decodeURIComponent(m[1]))); } catch { /* odd entry */ }
    }
  }
  return [...out].filter((d) => /^[a-z]:\\/i.test(d));
}

/** "a.ts - my-app - Visual Studio Code" → "my-app" (also "● a.ts - my-app (Workspace) - Cursor"). */
function projectName(title) {
  const parts = String(title || '').split(' - ').map((s) => s.trim());
  if (parts.length < 2 || !/visual studio code|cursor/i.test(parts[parts.length - 1])) return '';
  return parts[parts.length - 2].replace(/\s*\((workspace|wsl.*|ssh.*)\)$/i, '').replace(/\s*\[.*\]$/, '');
}

function findFolder(name) {
  if (!name) return '';
  const known = knownFolders();
  const hit = known.find((d) => path.basename(d).toLowerCase() === name.toLowerCase() && fs.existsSync(d));
  if (hit) return hit;
  // a project that moved, or was opened another way: look next to the folders VS Code knows (and one level below them)
  const roots = [...new Set(known.flatMap((d) => [path.dirname(d), path.dirname(path.dirname(d))]))];
  for (const r of roots) {
    const direct = path.join(r, name); if (fs.existsSync(path.join(direct, '.git')) || fs.existsSync(path.join(direct, 'package.json'))) return direct;
    let subs = []; try { subs = fs.readdirSync(r, { withFileTypes: true }).filter((e) => e.isDirectory()).slice(0, 60); } catch { continue; }
    for (const e of subs) { const d = path.join(r, e.name, name); if (fs.existsSync(path.join(d, '.git')) || fs.existsSync(path.join(d, 'package.json'))) return d; }
  }
  return '';
}

function createDev({ runInTerminal, docker, dataDir, getSettings }) {
  async function state(title) {
    const name = projectName(title); const dir = findFolder(name);
    if (!dir) return { name, dir: '' };
    let scripts = {};
    try { scripts = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts || {}; } catch { /* not a node project */ }
    const st = await git(dir, ['status', '--porcelain=v1', '-b']);
    let g = null;
    if (st != null) {
      const [head, ...rest] = st.split(/\r?\n/).filter(Boolean);
      const b = head?.match(/^## (.+?)(?:\.\.\.\S+)?(?: \[(?:ahead (\d+))?(?:, )?(?:behind (\d+))?\])?$/) || [];
      g = { branch: b[1] || '?', ahead: +b[2] || 0, behind: +b[3] || 0, files: rest.slice(0, 40).map((l) => ({ s: l.slice(0, 2).trim() || '?', f: l.slice(3) })), changed: rest.length };
    }
    // containers whose compose file lives in this folder (or whose project has the folder's name)
    const ds = await docker.op({ op: 'dockerstate' }).catch(() => ({ running: false }));
    const low = dir.toLowerCase();
    const containers = (ds.containers || []).filter((c) => (c.workdir && c.workdir.toLowerCase().startsWith(low)) || (c.project && c.project === path.basename(dir).toLowerCase().replace(/[^a-z0-9_-]/g, '')));
    return { name, dir, git: g, scripts: Object.keys(scripts).slice(0, 24), docker: { running: ds.running !== false, error: ds.error, containers } };
  }

  async function op(m) {
    switch (m.op) {
      case 'devstate': return state(m.title);
      case 'devrun': { // one package.json script, in a terminal on the PC, in the project folder
        const s = await state(m.title);
        if (!s.dir) throw new Error('VS Code project folder not found');
        if (!s.scripts.includes(m.script) || !/^[\w:.@/-]+$/.test(m.script)) throw new Error('No such script');
        const pm = fs.existsSync(path.join(s.dir, 'pnpm-lock.yaml')) ? 'pnpm' : fs.existsSync(path.join(s.dir, 'yarn.lock')) ? 'yarn' : 'npm';
        runInTerminal(`${pm} run ${m.script}`, s.dir, dataDir, getSettings().terminal);
        return { ok: true, cmd: `${pm} run ${m.script}` };
      }
      default: throw new Error('Unknown dev action');
    }
  }
  return { op };
}

module.exports = { createDev, projectName };
