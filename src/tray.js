// The tray icon next to the PC clock (src/platform/tray.ps1): shows whether a phone is connected,
// pops up a note when a phone connects or pairs, and has Pair / Restart / Open log / Quit.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

function createTray({ onPair, onSettings, onRestart, onLog, onQuit }) {
  if (process.platform !== 'win32') return { set() {}, note() {}, stop() {} };
  let proc = null; let stopped = false; let last = '';
  const start = () => {
    proc = spawn('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(__dirname, 'platform', 'tray.ps1')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    proc.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const w = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        ({ pair: onPair, settings: onSettings, restart: onRestart, log: onLog, quit: onQuit })[w]?.();
      }
    });
    proc.stderr.on('data', (d) => console.error('[tray]', String(d).trim()));
    proc.on('exit', () => { proc = null; if (!stopped) setTimeout(() => { if (!stopped) { start(); if (last) write(last); } }, 3000); }); // came back if it crashed
  };
  const write = (line) => { try { proc?.stdin.write(line.replace(/[\r\n]/g, ' ') + '\n'); } catch { /* restarting */ } };
  start();
  return {
    set(color, text) { const line = `state ${color} ${text}`; if (line !== last) { last = line; write(line); } },
    note(title, text) { write(`note ${title}|${text}`); },
    stop() { stopped = true; try { proc?.stdin.end(); proc?.kill(); } catch { /* gone */ } },
  };
}

/** The file that starts Phone Deck at sign-in, used by "Restart". */
const startupFile = () => path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Phone Deck.vbs');
const hasStartup = () => fs.existsSync(startupFile());

module.exports = { createTray, startupFile, hasStartup };
