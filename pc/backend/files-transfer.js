// Files page: send a PC file to the phone, or a phone file into a PC folder.
// The phone asks for a one-time ticket over its logged-in connection, then uses
//   GET  /api/file?k=ticket                 -> the file (the Android app saves it to the phone's Downloads)
//   POST /api/upload?k=ticket&name=photo.jpg -> the bytes are saved into the folder the ticket names
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const tickets = new Map(); // ticket -> { kind: 'get' | 'put', path, until }

function makeTicket(kind, p) {
  const now = Date.now();
  for (const [k, t] of tickets) if (t.until < now) tickets.delete(k);
  const k = crypto.randomBytes(24).toString('hex');
  tickets.set(k, { kind, path: p, until: now + (kind === 'get' ? 120_000 : 300_000) });
  return k;
}
function take(url, kind) {
  const k = url.searchParams.get('k') || '';
  const t = tickets.get(k);
  if (!t || t.kind !== kind || t.until < Date.now()) return null;
  // Uploads: one use. Downloads: the phone's WebView looks at the link first, then Android's downloader
  // fetches it again, so allow a few uses within the ticket's 2 minutes.
  t.uses = (t.uses || 0) + 1;
  if (kind === 'put' || t.uses >= 4) tickets.delete(k);
  return t;
}
/** "photo.jpg" already there? use "photo (2).jpg", like Explorer. */
function freeName(dir, name) {
  const ext = path.extname(name); const base = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name);
  for (let i = 2; fs.existsSync(p) && i < 1000; i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

function download(req, res, url) {
  const t = take(url, 'get');
  if (!t) { res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end('This link has expired. Ask again from the phone.'); }
  fs.stat(t.path, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('That file is no longer there.'); }
    const name = path.basename(t.path);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': st.size,
      // Android's downloader only understands a plain ascii filename="..."; for other names it uses the link's last part (/api/file/<name>)
      'Content-Disposition': /^[\x20-\x7e]+$/.test(name) && !name.includes('"') ? `attachment; filename="${name}"` : 'attachment',
    });
    fs.createReadStream(t.path).pipe(res);
  });
}

function upload(req, res, url) {
  const t = req.method === 'POST' && take(url, 'put');
  const reply = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (!t) return reply(403, { error: 'This upload link has expired' });
  const name = String(url.searchParams.get('name') || 'upload').replace(/[\\/:*?"<>|]/g, '_').slice(0, 200) || 'upload';
  const dest = freeName(t.path, name); const part = dest + '.part';
  const out = fs.createWriteStream(part);
  req.pipe(out);
  const fail = (e) => { out.destroy(); fs.rm(part, { force: true }, () => {}); reply(500, { error: e.message }); };
  req.on('error', fail); out.on('error', fail);
  req.on('aborted', () => { out.destroy(); fs.rm(part, { force: true }, () => {}); });
  out.on('finish', () => fs.rename(part, dest, (e) => (e ? fail(e) : reply(200, { path: dest, name: path.basename(dest) }))));
}

module.exports = { makeTicket, download, upload };
