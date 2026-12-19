// The tray icon next to the PC clock (backend/platform/tray.ps1): shows whether a phone is connected,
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
// Phone Deck.lnk (opens "Phone Deck.exe --startup") when the app is built, else the older Phone Deck.vbs.
const startupDir = () => path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
const startupFile = () => ['Phone Deck.lnk', 'Phone Deck.vbs'].map((f) => path.join(startupDir(), f)).find((f) => fs.existsSync(f)) || path.join(startupDir(), 'Phone Deck.lnk');
const hasStartup = () => fs.existsSync(startupFile());

module.exports = { createTray, startupFile, hasStartup };
