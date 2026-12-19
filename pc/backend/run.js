// Keeps Phone Deck running: starts backend/server.js, starts it again if it crashes, and writes its output
// to %APPDATA%\PhoneDeck\agent.log (a new file at 5 MB; the previous one is kept as agent.old.log).
// Exit codes from server.js: 0 = quit (stop for good), 75 = restart now, anything else = crash (restart after a pause).
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const dir = process.env.PHONEDECK_DATA || path.join(process.env.APPDATA || path.join(require('os').homedir(), '.phone-deck'), 'PhoneDeck');
fs.mkdirSync(dir, { recursive: true });
const LOG = path.join(dir, 'agent.log');
const MAX = 5 * 1024 * 1024;

let out = null;
function open() { out = fs.createWriteStream(LOG, { flags: 'a' }); }
function write(chunk) {
  try { if (fs.statSync(LOG).size > MAX) { out.end(); fs.renameSync(LOG, path.join(dir, 'agent.old.log')); open(); } } catch { /* first write */ }
  out.write(chunk);
}
// older versions wrote the pairing PIN into the log: take those lines out once
try {
  const txt = fs.readFileSync(LOG, 'utf8');
  const clean = txt.split(/\r?\n/).filter((l) => !/Enter this PIN/.test(l)).join('\n');
  if (clean !== txt) fs.writeFileSync(LOG, clean);
} catch { /* no log yet */ }
open();

let crashes = []; let child = null; let stopping = false;
function start() {
  child = spawn(process.execPath, [path.join(__dirname, 'server.js'), ...process.argv.slice(2)], {
    cwd: path.join(__dirname, '..'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PD_SUPERVISED: '1' },
  });
  child.stdout.on('data', write); child.stderr.on('data', write);
  child.on('exit', (code) => {
    child = null;
    if (stopping || code === 0) { write(`${new Date().toISOString()} stopped\n`); return out.end(() => process.exit(0)); }
    if (code === 75) return start();
    // crashed: wait a little, longer if it keeps crashing (2 s, 4 s, 8 s ... at most 60 s)
    const now = Date.now(); crashes = crashes.filter((t) => now - t < 10 * 60000); crashes.push(now);
    const wait = Math.min(60000, 1000 * 2 ** crashes.length);
    write(`${new Date().toISOString()} Phone Deck stopped (code ${code}); starting again in ${wait / 1000} s\n`);
    setTimeout(start, wait);
  });
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopping = true; if (child) child.kill(); else process.exit(0); });
start();
