'use strict';
// OS-specific helpers. Windows is the target; other OSes get best-effort
// fallbacks so the agent can be developed and tested anywhere.

const { spawn, exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const readline = require('readline');

const IS_WIN = process.platform === 'win32';
// Never run a program from the project folder by accident: a repo with its own git.js would
// otherwise be run (or opened in a pop-up) in place of the real git.
if (IS_WIN) process.env.NoDefaultCurrentDirectoryInExePath = '1';

// ---------------------------------------------------------------- keyboard
class InputHelper {
  constructor() {
    this.proc = null;
    this.queue = []; // pending {resolve, reject}
    this.ready = null;
  }

  start() {
    if (this.ready) return this.ready;
    if (!IS_WIN) {
      this.ready = Promise.reject(new Error('Keyboard actions are only supported on Windows'));
      this.ready.catch(() => {});
      return this.ready;
    }
    const script = path.join(__dirname, 'input-helper.ps1');
    this.proc = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });

    this.ready = new Promise((resolve, reject) => {
      const rl = readline.createInterface({ input: this.proc.stdout });
      let started = false;
      rl.on('line', (line) => {
        line = line.trim();
        if (!started) {
          if (line === 'ready') { started = true; resolve(); }
          return;
        }
        const pending = this.queue.shift();
        if (!pending) return;
        if (line.startsWith('err')) pending.reject(new Error(line.slice(4) || 'Input error'));
        else pending.resolve(line);
      });
      this.proc.stderr.on('data', (d) => console.error('[input-helper]', d.toString().trim()));
      this.proc.on('error', (err) => { if (!started) reject(err); });
      this.proc.on('exit', (code) => {
        if (!started) reject(new Error('Input helper exited with code ' + code));
        for (const p of this.queue.splice(0)) p.reject(new Error('Input helper stopped'));
        this.proc = null;
        this.ready = null; // restart lazily on next use
      });
    });
    this.ready.catch(() => { this.ready = null; });
    return this.ready;
  }

  async send(line) {
    await this.start();
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.proc.stdin.write(line + '\n');
    });
  }

  async combo(vks) { return this.send('combo ' + vks.join(',')); }
  async text(str) { return this.send('text ' + Buffer.from(str, 'utf8').toString('base64')); }
  async moveTo(x, y) { return this.send(`moveto ${x | 0} ${y | 0}`); }
  async move(dx, dy) { return this.send(`move ${dx | 0} ${dy | 0}`); }
  async button(b, how) { return this.send(`button ${b} ${how}`); }
  async wheel(n, horizontal) { return this.send(`wheel ${n | 0} ${horizontal ? 'h' : 'v'}`); }

  /** { app, title } of the focused window on the PC. */
  async foreground() {
    const line = await this.send('fg');
    const body = line.replace(/^ok ?/, '');
    const i = body.indexOf('|');
    return { app: i < 0 ? body : body.slice(0, i), title: i < 0 ? '' : body.slice(i + 1) };
  }

  stop() { if (this.proc) this.proc.kill(); }
}

const input = new InputHelper();

// ---------------------------------------------------------------- launching
/** Open an app, file, folder, URL or URI with the OS default handler. */
function openTarget(target, args = '') {
  return new Promise((resolve, reject) => {
    let child;
    if (IS_WIN) {
      const q = (s) => '"' + String(s).replace(/"/g, '') + '"';
      const line = `start "" ${q(target)}${args ? ' ' + args : ''}`;
      child = spawn('cmd.exe', ['/d', '/s', '/c', `"${line}"`],
        { windowsVerbatimArguments: true, windowsHide: true, detached: true, stdio: 'ignore' });
    } else {
      const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
      child = spawn(opener, [target], { detached: true, stdio: 'ignore' });
    }
    child.on('error', reject);
    child.on('spawn', () => { child.unref(); resolve(); });
  });
}

// ---------------------------------------------------------------- commands
/** Run a command hidden and capture its output. */
function runCaptured(command, cwd, timeoutMs = 60000) {
  return new Promise((resolve) => {
    exec(command, {
      cwd: cwd || os.homedir(),
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    }, (err, stdout, stderr) => {
      resolve({
        code: err ? (err.killed ? 'timeout' : err.code ?? 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || '') || (err && !stdout ? err.message : ''),
      });
    });
  });
}

/** Open a new visible terminal window running the command, left open after. */
function runInTerminal(command, cwd, dataDir, terminal = 'auto') {
  cwd = cwd || os.homedir();
  if (!IS_WIN) {
    const child = spawn('x-terminal-emulator', ['-e', 'sh', '-c', `cd "${cwd}" && ${command}; exec $SHELL`],
      { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return Promise.resolve();
  }
  // Write a small .cmd file so any characters in the command (& | > etc.) are safe.
  const runDir = path.join(dataDir, 'run');
  fs.mkdirSync(runDir, { recursive: true });
  const file = path.join(runDir, 'cmd-' + Date.now() + '-' + Math.floor(Math.random() * 1e6) + '.cmd');
  fs.writeFileSync(file, `@echo off\r\ncd /d "${cwd}"\r\n${command}\r\n`);
  cleanupOldRunFiles(runDir);

  const useWt = terminal === 'wt' || (terminal === 'auto' && hasWindowsTerminal());
  const line = useWt
    ? `start "" wt.exe -d "${cwd}" cmd.exe /k "${file}"`
    : `start "Phone Deck" /D "${cwd}" cmd.exe /k "${file}"`;
  return new Promise((resolve, reject) => {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${line}"`],
      { windowsVerbatimArguments: true, windowsHide: true, detached: true, stdio: 'ignore' });
    child.on('error', reject);
    child.on('spawn', () => { child.unref(); resolve(); });
  });
}

let wtCache = null;
function hasWindowsTerminal() {
  if (wtCache !== null) return wtCache;
  const p = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'wt.exe');
  wtCache = fs.existsSync(p);
  return wtCache;
}

function cleanupOldRunFiles(dir) {
  const cutoff = Date.now() - 24 * 3600 * 1000;
  try {
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
    }
  } catch { /* ignore */ }
}

// ---------------------------------------------------------------- line helpers
/**
 * A long-running PowerShell script that answers "<id> <cmd> [args]" lines with
 * "<id> ok <json>" or "<id> err <message>". Restarts on the next call if it dies.
 */
class LineHelper {
  constructor(file, name) { this.file = file; this.name = name; this.proc = null; this.ready = null; this.pending = new Map(); this.seq = 0; }

  start() {
    if (this.ready) return this.ready;
    if (!IS_WIN) {
      this.ready = Promise.reject(new Error('Only supported on Windows'));
      this.ready.catch(() => {});
      return this.ready;
    }
    this.proc = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, this.file)],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const proc = this.proc;
    this.ready = new Promise((resolve, reject) => {
      let started = false;
      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        line = line.trim();
        if (!started) { if (line === 'ready') { started = true; resolve(); } return; }
        const m = /^(\d+) (ok|err) ?(.*)$/s.exec(line);
        if (!m) return;
        const p = this.pending.get(m[1]);
        if (!p) return;
        this.pending.delete(m[1]);
        clearTimeout(p.timer);
        if (m[2] === 'err') return p.reject(new Error(m[3] || this.name + ' error'));
        try { p.resolve(JSON.parse(m[3])); } catch { p.resolve(m[3]); }
      });
      let errText = '';
      proc.stderr.on('data', (d) => { errText += d; console.error(`[${this.name}]`, d.toString().trim()); });
      proc.on('error', (err) => { if (!started) reject(err); });
      proc.on('exit', (code) => {
        if (!started) reject(new Error(`${this.name} failed to start (${code}) ${errText.trim().split(/\r?\n/)[0] || ''}`.trim()));
        for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(this.name + ' stopped')); }
        this.pending.clear();
        if (this.proc === proc) { this.proc = null; this.ready = null; }
      });
    });
    this.ready.catch(() => { this.ready = null; this.proc = null; });
    return this.ready;
  }

  async call(cmd, ...args) {
    // close the helper after 5 quiet minutes (no phone connected): ~70 MB back; the next call starts it again in ~1 s
    clearTimeout(this.idle);
    this.idle = setTimeout(() => { if (!this.pending.size) this.stop(); }, 5 * 60000);
    this.idle.unref?.();
    await this.start();
    const id = String(++this.seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${this.name}: ${cmd} timed out`)); }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write([id, cmd, ...args].join(' ') + '\n');
    });
  }

  stop() { if (this.proc) this.proc.kill(); }
}

const hub = new LineHelper('winhub.ps1', 'winhub');
const media = new LineHelper('media.ps1', 'media');

/** op: 'get' | 'set' (level 0-100) | 'mute' | 'unmute'. Resolves { level, muted }. */
function volume(op = 'get', level = -1) {
  if (op === 'set') return hub.call('volset', Math.max(0, Math.min(100, Math.round(level))));
  if (op === 'mute') return hub.call('mute', 1);
  if (op === 'unmute') return hub.call('mute', 0);
  return hub.call('vol');
}

module.exports = { IS_WIN, input, openTarget, runCaptured, runInTerminal, volume, hub, media, LineHelper };
