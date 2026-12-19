'use strict';
// Spotify Web API for the media zone: your playlists and albums as cover art,
// tap to play. Uses your own Spotify developer app (Client ID) with PKCE, so no
// secret is stored. Since Feb 2026 a Development Mode app needs its owner to have
// Spotify Premium, and starting playback always needs Premium.
//
// Sign-in runs on the PC browser at http://127.0.0.1:<port>/spotify/login. Add
// that callback (http://127.0.0.1:<port>/spotify/callback) as a Redirect URI in
// the Spotify developer dashboard.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCOPES = [
  'user-read-playback-state', 'user-modify-playback-state', 'user-read-currently-playing',
  'playlist-read-private', 'playlist-read-collaborative', 'user-library-read', 'user-library-modify',
  'user-read-recently-played',
].join(' ');
const API = 'https://api.spotify.com/v1';
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

class Spotify {
  constructor({ dataDir, port, getClientId, openTarget }) {
    this.file = path.join(dataDir, 'spotify.json');
    this.port = port;
    this.getClientId = getClientId;
    this.openTarget = openTarget;
    this.pkce = null; // { verifier, state, at }
    this.cache = {}; // kind -> { at, items }
    this.cacheFile = path.join(dataDir, 'spotify-cache.json'); // the library, kept on disk so the first open after a restart is instant
    try { this.cache = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')); } catch { /* none yet */ }
    this.tok = this.load();
  }

  get redirectUri() { return `http://127.0.0.1:${this.port}/spotify/callback`; }
  load() { try { return JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return null; } }
  save() { fs.writeFileSync(this.file, JSON.stringify(this.tok, null, 2)); }

  status() {
    const clientId = this.getClientId();
    return { configured: !!clientId, connected: !!(this.tok && this.tok.refresh && this.tok.clientId === clientId), redirectUri: this.redirectUri, user: this.tok?.user || '' };
  }

  // ------------------------------------------------------------ sign-in (PC browser)
  loginUrl() {
    const clientId = this.getClientId();
    if (!clientId) throw new Error('Add your Spotify Client ID in settings first');
    const verifier = b64url(crypto.randomBytes(48));
    const state = b64url(crypto.randomBytes(12));
    this.pkce = { verifier, state, at: Date.now(), clientId };
    const q = new URLSearchParams({
      client_id: clientId, response_type: 'code', redirect_uri: this.redirectUri, scope: SCOPES, state,
      code_challenge_method: 'S256', code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()),
    });
    return 'https://accounts.spotify.com/authorize?' + q;
  }

  async callback(params) {
    if (params.get('error')) throw new Error('Spotify said: ' + params.get('error'));
    const p = this.pkce;
    if (!p || params.get('state') !== p.state || Date.now() - p.at > 10 * 60000) throw new Error('Sign-in expired. Start again from the phone.');
    this.pkce = null;
    const t = await this.token({ grant_type: 'authorization_code', code: params.get('code'), redirect_uri: this.redirectUri, code_verifier: p.verifier, client_id: p.clientId });
    this.tok = { clientId: p.clientId, refresh: t.refresh_token, access: t.access_token, expires: Date.now() + (t.expires_in - 60) * 1000 };
    try { const me = await this.api('GET', '/me'); this.tok.user = me.display_name || me.id; } catch { /* name is optional */ }
    this.save();
    this.cache = {};
  }

  async token(body) {
    const res = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('Spotify sign-in failed: ' + (j.error_description || j.error || res.status));
    return j;
  }

  logout() { this.tok = null; this.cache = {}; for (const f of [this.file, this.cacheFile]) try { fs.unlinkSync(f); } catch { /* none */ } }

  async access() {
    if (!this.status().connected) throw new Error('Spotify is not connected');
    if (this.tok.access && Date.now() < this.tok.expires) return this.tok.access;
    const t = await this.token({ grant_type: 'refresh_token', refresh_token: this.tok.refresh, client_id: this.tok.clientId });
    this.tok.access = t.access_token;
    this.tok.expires = Date.now() + (t.expires_in - 60) * 1000;
    if (t.refresh_token) this.tok.refresh = t.refresh_token;
    this.save();
    return this.tok.access;
  }

  async api(method, url, body) {
    const res = await fetch(API + url, {
      method, signal: AbortSignal.timeout(12000), // a hung request used to leave the phone loading forever
      headers: { Authorization: 'Bearer ' + await this.access(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return null;
    const text = await res.text();
    let j = null; try { j = text ? JSON.parse(text) : null; } catch { /* not json */ }
    if (!res.ok) {
      const err = new Error(j?.error?.message || `Spotify error ${res.status}`);
      err.status = res.status; err.reason = j?.error?.reason;
      if (err.reason === 'PREMIUM_REQUIRED') err.message = 'Spotify Premium is needed to control playback';
      throw err;
    }
    return j;
  }

  // ------------------------------------------------------------ library
  /** fresh: the user asked to reload (wait for Spotify). skip: background update (ignore what we have). */
  async library(kind = 'playlists', fresh = false, skip = false) {
    if (fresh) this.cache = {}; // a refresh covers every list (mine and following share the playlists)
    const c = this.cache[kind];
    if (!fresh && !skip && c) {
      // Answer at once with what we have; if it is older than 5 minutes, update it in the background for next time.
      if (Date.now() - c.at > 5 * 60000 && !this.updating?.[kind]) {
        (this.updating ||= {})[kind] = true;
        this.library(kind, false, true).catch(() => {}).finally(() => { this.updating[kind] = false; });
      }
      return c.items;
    }
    const t0 = Date.now();
    const img = (images) => (images && images.length ? (images.find((i) => i.width && i.width <= 320) || images[0]).url : '');
    let items = [];
    if (kind === 'mine' || kind === 'following') {
      // mine: playlists you made or collaborate on, plus Liked Songs. following: everyone else's.
      if (!this.meId) this.meId = (await this.api('GET', '/me')).id;
      const isMine = (p) => p.liked || p.collab || p.ownerId === this.meId;
      items = (await this.library('playlists', fresh, skip)).filter((p) => isMine(p) === (kind === 'mine'));
    } else if (kind === 'playlists') {
      for (let offset = 0; offset < 150; offset += 50) {
        const j = await this.api('GET', `/me/playlists?limit=50&offset=${offset}`);
        items.push(...(j.items || []).filter(Boolean).map((p) => ({
          uri: p.uri, name: p.name, image: img(p.images), sub: `${(p.items || p.tracks)?.total ?? ''} songs`.trim(), owner: p.owner?.display_name || '', ownerId: p.owner?.id || '', collab: !!p.collaborative,
        })));
        if (!j.next) break;
      }
      items.unshift({ uri: 'liked', name: 'Liked Songs', image: '', sub: 'your likes', liked: true });
    } else if (kind === 'albums') {
      const j = await this.api('GET', '/me/albums?limit=50');
      items = (j.items || []).map(({ album: a }) => ({ uri: a.uri, name: a.name, image: img(a.images), sub: (a.artists || []).map((x) => x.name).join(', ') }));
    } else if (kind === 'recent') {
      const j = await this.api('GET', '/me/player/recently-played?limit=50');
      const seen = new Set();
      for (const it of j.items || []) {
        const a = it.track?.album;
        if (!a || seen.has(a.uri)) continue;
        seen.add(a.uri);
        items.push({ uri: a.uri, name: a.name, image: img(a.images), sub: (a.artists || []).map((x) => x.name).join(', ') });
      }
    } else throw new Error('Unknown library ' + kind);
    this.cache[kind] = { at: Date.now(), items };
    try { fs.writeFileSync(this.cacheFile, JSON.stringify(this.cache)); } catch { /* not important */ }
    console.log(`[spotify] ${kind} loaded from spotify in ${Date.now() - t0} ms`);
    return items;
  }

  // ------------------------------------------------------------ playback
  async now() {
    const p = await this.api('GET', '/me/player');
    if (!p || !p.item) return { none: true };
    const it = p.item;
    return {
      playing: p.is_playing, position: Math.round(p.progress_ms / 1000), duration: Math.round(it.duration_ms / 1000),
      title: it.name, artist: (it.artists || []).map((a) => a.name).join(', '), album: it.album?.name || '',
      image: it.album?.images?.[0]?.url || '', uri: it.uri, context: p.context?.uri || '',
      shuffle: p.shuffle_state, repeat: p.repeat_state, device: p.device?.name || '', volume: p.device?.volume_percent,
    };
  }

  /** The next songs. Spotify pads a short queue by repeating the same song, so each one is listed once. */
  async queue() {
    const j = await this.api('GET', '/me/player/queue');
    const seen = new Set([j?.currently_playing?.uri]);
    const items = [];
    for (const t of j?.queue || []) {
      if (!t || seen.has(t.uri) || items.length >= 10) continue;
      seen.add(t.uri);
      const images = t.album?.images || t.images || t.show?.images || [];
      items.push({ uri: t.uri, name: t.name, artist: t.show?.name || (t.artists || []).map((a) => a.name).join(', '), art: images[images.length - 1]?.url || '' });
    }
    return { items };
  }

  async devices() { return (await this.api('GET', '/me/player/devices')).devices || []; }

  /** This PC's Spotify app (matched by computer name), else any computer. */
  pcDevice(list) {
    const host = require('os').hostname().toLowerCase();
    const pcs = list.filter((d) => d.type === 'Computer');
    return pcs.find((d) => d.name.toLowerCase() === host) || pcs.find((d) => d.name.toLowerCase().includes(host)) || pcs[0] || null;
  }

  /** Where to play: always this PC. Opens Spotify on the PC when it is closed. */
  async device() {
    let dev = this.pcDevice(await this.devices());
    if (dev) return dev;
    await this.openTarget('spotify:').catch(() => {});
    for (let i = 0; i < 10 && !dev; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      dev = this.pcDevice(await this.devices());
    }
    if (!dev) throw new Error('Spotify did not start on the PC. Open it once and try again.');
    return dev;
  }

  /** Spotify Connect devices for the phone: which one plays, and this PC marked. */
  async deviceList() {
    const list = await this.devices();
    const pc = this.pcDevice(list);
    return list.map((d) => ({ id: d.id, name: d.name, type: d.type, active: d.is_active, volume: d.volume_percent, pc: !!pc && d.id === pc.id, restricted: d.is_restricted }));
  }

  /** Move playback to another device (keeps the song and position). */
  async transfer(id, play = true) {
    if (!/^[\w-]+$/.test(id)) throw new Error('Unknown device');
    await this.api('PUT', '/me/player', { device_ids: [id], play });
    return { ok: true };
  }

  async volume(level) {
    const v = Math.max(0, Math.min(100, Math.round(level)));
    if (!Number.isFinite(v)) throw new Error('Bad volume');
    await this.api('PUT', '/me/player/volume?volume_percent=' + v);
    return { volume: v };
  }

  /** Transport through the Web API (used when Windows has no media session, e.g. playing elsewhere). */
  async control(op, arg) {
    const map = { toggle: null, play: ['PUT', '/me/player/play'], pause: ['PUT', '/me/player/pause'], next: ['POST', '/me/player/next'], prev: ['POST', '/me/player/previous'] };
    if (op === 'seek') { await this.api('PUT', '/me/player/seek?position_ms=' + Math.max(0, Math.round(Number(arg) * 1000) || 0)); return { ok: true }; }
    if (op === 'shuffle') { await this.api('PUT', '/me/player/shuffle?state=' + (Number(arg) ? 'true' : 'false')); return { ok: true }; }
    if (op === 'repeat') { await this.api('PUT', '/me/player/repeat?state=' + (['off', 'track', 'context'][Number(arg)] || 'off')); return { ok: true }; }
    if (op === 'skip') {
      // Jump to a song in Up next: Spotify has no "play queue item", so skip forward that many times.
      const n = Math.min(10, Math.max(1, Number(arg) || 1));
      for (let i = 0; i < n; i++) { await this.api('POST', '/me/player/next'); await new Promise((r) => setTimeout(r, 250)); }
      return { ok: true };
    }
    if (!(op in map)) throw new Error('Unknown Spotify control');
    let m = map[op];
    if (op === 'toggle') { const n = await this.now(); m = n.playing ? map.pause : map.play; }
    await this.api(m[0], m[1]);
    return { ok: true };
  }

  /** Play a playlist / album (or "liked") from the start, optionally shuffled. */
  async play(uri, shuffle = false) {
    const dev = await this.device();
    const q = `?device_id=${encodeURIComponent(dev.id)}`;
    await this.api('PUT', `/me/player/shuffle?state=${shuffle ? 'true' : 'false'}&device_id=${encodeURIComponent(dev.id)}`).catch(() => {});
    if (uri === 'liked') {
      const j = await this.api('GET', '/me/tracks?limit=50');
      const uris = (j.items || []).map((x) => x.track?.uri).filter(Boolean);
      if (!uris.length) throw new Error('No liked songs yet');
      await this.api('PUT', '/me/player/play' + q, { uris });
    } else {
      await this.api('PUT', '/me/player/play' + q, { context_uri: uri });
    }
    return { device: dev.name };
  }

  /** One page of songs in a playlist, an album or "liked". `next` is the offset of the next page, or null. */
  async tracks(uri, offset = 0) {
    const [, type, id] = /^spotify:(playlist|album):(\w+)$/.exec(uri) || [];
    if (!id && uri !== 'liked') throw new Error('Unknown playlist');
    const from = Math.max(0, Math.floor(Number(offset)) || 0);
    const base = uri === 'liked' ? '/me/tracks' : type === 'album' ? `/albums/${id}/tracks` : `/playlists/${id}/items`;
    let j;
    try { j = await this.api('GET', `${base}?limit=50&offset=${from}`); } catch (err) {
      // Spotify's 2026 rule: an app may only list playlists its user owns or collaborates on.
      if (type === 'playlist' && (err.status === 403 || err.status === 404)) throw new Error('Spotify only lets apps list songs of playlists you own. You can still play this one.');
      throw err;
    }
    const items = [];
    (j?.items || []).forEach((x, i) => {
      const t = type === 'album' ? x : x?.item || x?.track;
      if (!t?.uri || t.is_local) return;
      const images = t.album?.images || t.images || [];
      items.push({ uri: t.uri, name: t.name, artist: t.show?.name || (t.artists || []).map((a) => a.name).join(', '), art: images[images.length - 1]?.url || '', duration: Math.round((t.duration_ms || 0) / 1000), index: from + i });
    });
    return { items, total: j?.total ?? items.length, next: j?.next ? from + 50 : null };
  }

  /** Play a playlist / album (or "liked") starting from one song. */
  async playTrack(uri, track, index = 0) {
    if (!/^spotify:(track|episode):\w+$/.test(track)) throw new Error('Unknown song');
    const body = { context_uri: uri, offset: { uri: track } };
    if (uri === 'liked') { // not a context Spotify can play, so send the songs themselves
      const { items } = await this.tracks('liked', index);
      delete body.context_uri; delete body.offset;
      body.uris = [track, ...items.map((t) => t.uri).filter((u) => u !== track)].slice(0, 50);
    }
    const dev = await this.device();
    await this.api('PUT', '/me/player/play?device_id=' + encodeURIComponent(dev.id), body);
    return { device: dev.name };
  }

  async like() {
    const n = await this.now();
    if (n.none || !n.uri) throw new Error('Nothing is playing on Spotify');
    await this.api('PUT', '/me/library?uris=' + encodeURIComponent(n.uri));
    return { liked: n.title };
  }
}

module.exports = { Spotify };
