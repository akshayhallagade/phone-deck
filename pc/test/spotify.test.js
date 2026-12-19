'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Spotify } = require('../backend/spotify.js');

test('queue: skips the current song and repeats, handles episodes and nothing playing', async () => {
  const s = new Spotify({ dataDir: 'no-such-dir', port: 1, getClientId: () => '' });
  const song = (n) => ({ uri: n, name: n, artists: [{ name: 'x' }, { name: 'y' }], album: { images: [{ url: 'big' }, { url: 'small' }] } });
  s.api = async () => ({ currently_playing: song('a'), queue: [song('b'), song('a'), song('b'), { uri: 'e', name: 'ep', show: { name: 'pod' } }] });
  assert.deepEqual(await s.queue(), { items: [
    { uri: 'b', name: 'b', artist: 'x, y', art: 'small' },
    { uri: 'e', name: 'ep', artist: 'pod', art: '' },
  ] });
  s.api = async () => null;
  assert.deepEqual(await s.queue(), { items: [] });
});

test('tracks: pages through songs, skips local files, explains playlists Spotify will not list', async () => {
  const s = new Spotify({ dataDir: 'no-such-dir', port: 1, getClientId: () => '' });
  let url;
  s.api = async (m, u) => { url = u; return { total: 120, next: 'more', items: [{ item: { uri: 'spotify:track:1', name: 'a', artists: [{ name: 'x' }], duration_ms: 61000 } }, { item: null }, { item: { uri: 'l', is_local: true } }] }; };
  const r = await s.tracks('spotify:playlist:abc', 50);
  assert.equal(url, '/playlists/abc/items?limit=50&offset=50');
  assert.deepEqual(r, { items: [{ uri: 'spotify:track:1', name: 'a', artist: 'x', art: '', duration: 61, index: 50 }], total: 120, next: 100 });
  s.api = async () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); };
  await assert.rejects(s.tracks('spotify:playlist:abc'), /playlists you own/);
  await assert.rejects(s.tracks('spotify:playlist:../me'), /Unknown playlist/);
});

test('playTrack: starts the playlist at that song; liked sends the songs', async () => {
  const s = new Spotify({ dataDir: 'no-such-dir', port: 1, getClientId: () => '' });
  s.device = async () => ({ id: 'd', name: 'pc' });
  let body;
  s.api = async (m, u, b) => { if (m === 'PUT') body = b; return { items: [{ track: { uri: 'spotify:track:1', name: 'a' } }, { track: { uri: 'spotify:track:2', name: 'b' } }] }; };
  await s.playTrack('spotify:playlist:abc', 'spotify:track:1');
  assert.deepEqual(body, { context_uri: 'spotify:playlist:abc', offset: { uri: 'spotify:track:1' } });
  await s.playTrack('liked', 'spotify:track:1', 0);
  assert.deepEqual(body, { uris: ['spotify:track:1', 'spotify:track:2'] });
});
