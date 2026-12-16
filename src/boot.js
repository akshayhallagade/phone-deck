// "Before sign-in" helper. Windows starts it at boot (a scheduled task that runs as SYSTEM, made by
// setup.ps1 -BootHelper). While nobody is signed in, it answers the phone on the usual port with one small
// page: "the PC is at the sign-in screen" plus Restart and Shut down. As soon as someone signs in, it lets
// go of the port so the normal Phone Deck can start. Only already-paired phones (their saved login) can use it.
const http = require('http');
const os = require('os');
const { execFile } = require('child_process');
const store = require('./store'); // PHONEDECK_DATA points it at the signed-in user's data folder

const PORT = store.getSettings().port || 8765;
let server = null;

const signedIn = () => new Promise((res) => execFile('tasklist', ['/FI', 'IMAGENAME eq explorer.exe', '/NH'], { windowsHide: true }, (e, out) => res(!e && /explorer\.exe/i.test(String(out)))));

const PAGE = (host) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Phone Deck</title><style>body{margin:0;background:#0B0E0C;color:#D7E5DB;font:15px ui-monospace,Consolas,monospace;display:grid;place-items:center;min-height:100vh;text-align:center}
h1{color:#4ADE80;font-size:20px;margin:0 0 6px}p{color:#8A958E;margin:0 0 22px}button{background:none;border:1px solid #233029;color:#D7E5DB;border-radius:10px;padding:14px 22px;font:inherit;margin:0 6px}
button.r{color:#F87171;border-color:#F8717155}#m{margin-top:18px;color:#FACC15;min-height:1em}</style></head><body><div>
<h1>${host} is at the sign-in screen</h1><p>Sign in on the PC to use Phone Deck. From here you can only restart or shut it down.</p>
<button id="restart">restart</button><button class="r" id="shutdown">shut down</button><div id="m"></div>
<button id="again" style="margin-top:16px">check again</button></div><script>
const host=${JSON.stringify(host)}; const m=document.getElementById('m');
const token=(window.PhoneDeck&&PhoneDeck.sharedToken&&PhoneDeck.sharedToken(host))||'';
if(!token) m.textContent='This phone is not paired with '+host+'.';
async function go(what){ if(!confirm((what==='restart'?'Restart ':'Shut down ')+host+'?'))return;
 const r=await fetch('/api/boot/power',{method:'POST',body:JSON.stringify({token,what})}).then(x=>x.json()).catch(()=>({error:'no answer'}));
 m.textContent=r.ok?(what==='restart'?'Restarting… the app reconnects when the PC is back.':'Shutting down.'):(r.error||'failed'); }
document.getElementById('restart').onclick=()=>go('restart'); document.getElementById('shutdown').onclick=()=>go('shutdown');
document.getElementById('again').onclick=()=>location.reload(); setTimeout(()=>location.reload(),30000);
</script></body></html>`;

function handle(req, res) {
  const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
  const p = new URL(req.url, 'http://x').pathname;
  if (p === '/api/hello') { res.setHeader('Access-Control-Allow-Origin', '*'); return send(200, { app: 'phone-deck', host: os.hostname(), version: 'sign-in screen', platform: process.platform, os: 'at sign-in' }); }
  if (p === '/api/boot/power' && req.method === 'POST') {
    let body = ''; req.on('data', (c) => { body += c; if (body.length > 2000) req.destroy(); });
    return req.on('end', () => {
      let b = {}; try { b = JSON.parse(body); } catch { /* bad */ }
      if (!store.findClientByToken(String(b.token || ''))) return send(403, { error: 'This phone is not paired.' });
      const args = { restart: ['/r', '/t', '5'], shutdown: ['/s', '/t', '5'] }[b.what];
      if (!args) return send(400, { error: 'Unknown action' });
      console.log(new Date().toISOString(), 'boot helper:', b.what, 'from', req.socket.remoteAddress);
      execFile('shutdown', args, { windowsHide: true }, () => {});
      return send(200, { ok: true });
    });
  }
  return send(200, PAGE(os.hostname()), 'text/html; charset=utf-8');
}

async function tick() {
  const busy = await signedIn();
  if (busy && server) { server.close(); server = null; console.log(new Date().toISOString(), 'someone signed in: boot helper stepped aside'); }
  if (!busy && !server) {
    const s = http.createServer(handle);
    s.on('error', () => { server = null; }); // the normal Phone Deck still has the port
    s.listen(PORT, '0.0.0.0', () => console.log(new Date().toISOString(), 'boot helper answering on', PORT));
    server = s;
  }
}
tick(); setInterval(tick, 3000);
