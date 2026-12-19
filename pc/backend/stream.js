// Smooth live view: ffmpeg films one screen and sends it as H.264 video in small MP4 pieces.
// The phone gets a one-time ticket over its logged-in connection, then opens /api/stream?k=ticket.
const { spawn } = require('child_process');
const crypto = require('crypto');

const tickets = new Map(); // ticket -> { rect, until }

/** A ticket that lets one stream of this screen start within 30 seconds. */
function makeTicket(rect) {
  const now = Date.now();
  for (const [k, t] of tickets) if (t.until < now) tickets.delete(k);
  const k = crypto.randomBytes(24).toString('hex');
  tickets.set(k, { rect, until: now + 30_000 });
  return k;
}

const even = (n) => Math.max(2, Math.round(n) & ~1);

function ffmpegArgs({ x, y, w, h }, encoder, away) {
  const rate = away ? '2M' : '5M'; // away from home (over Tailscale) send less, so it stays smooth on mobile data
  const enc = encoder === 'nvenc'
    ? ['-c:v', 'h264_nvenc', '-preset', 'p1', '-tune', 'ull', '-zerolatency', '1', '-rc', 'cbr', '-b:v', rate]
    : ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-b:v', rate, '-maxrate', rate, '-bufsize', '1M'];
  return [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'gdigrab', '-framerate', '30', '-offset_x', String(x), '-offset_y', String(y),
    '-video_size', `${even(w)}x${even(h)}`, '-i', 'desktop',
    ...(away ? ['-vf', 'scale=1280:-2'] : w > 1920 ? ['-vf', 'scale=1920:-2'] : []),
    ...enc, '-g', '60', '-bf', '0', '-profile:v', 'high', '-level', '4.0', '-pix_fmt', 'yuv420p',
    '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof+frag_every_frame', 'pipe:1',
  ];
}

let encoder = 'nvenc'; // falls back to the CPU encoder once if the graphics card one will not start

function serve(req, res, url) {
  const t = tickets.get(url.searchParams.get('k') || '');
  tickets.delete(url.searchParams.get('k') || '');
  if (!t || t.until < Date.now()) { res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end('Ticket expired'); }
  res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
  let sent = 0;
  const start = (enc) => {
    const away = /^(::ffff:)?100\./.test(req.socket.remoteAddress || '');
    const ff = spawn('ffmpeg', ffmpegArgs(t.rect, enc, away), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    ff.stderr.on('data', (d) => { err += d; });
    ff.stdout.on('data', (d) => { sent += d.length; res.write(d); });
    ff.on('error', () => res.end()); // ffmpeg not installed: the phone falls back to pictures
    ff.on('close', () => {
      if (!sent && enc === 'nvenc' && !res.writableEnded) { encoder = 'x264'; console.log('stream: graphics card encoder failed, using CPU:', err.trim().split('\n')[0]); return start('x264'); }
      res.end();
    });
    current = ff;
  };
  let current = null;
  res.on('close', () => { if (current) current.kill(); });
  start(encoder);
}

module.exports = { makeTicket, serve };
