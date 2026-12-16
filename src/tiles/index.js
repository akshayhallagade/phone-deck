'use strict';
// Live tiles: a button can show a value that updates on its own (git branch,
// CPU, dev server status...). Each provider reads a value; the TileManager
// polls the providers used by the deck and pushes changes to the phones.

const providers = [
  require('./clock'),
  require('./cpu'),
  require('./memory'),
  require('./git'),
  require('./http'),
  require('./command'),
];
const registry = new Map(providers.map((p) => [p.type, p]));

function describe() {
  return providers.map(({ type, name, icon, fields, help, minInterval, defaultInterval }) =>
    ({ type, name, icon, help: help || '', fields: fields || [], minInterval, defaultInterval }));
}

class TileManager {
  constructor({ getDeck, getCtx, expandVars, onChange }) {
    this.getDeck = getDeck;
    this.getCtx = getCtx;
    this.expandVars = expandVars;
    this.onChange = onChange;
    this.tiles = new Map(); // key -> { live, nextAt, busy, value }
    this.timer = null;
    this.reload();
  }

  static key(pageId, buttonId) { return pageId + ':' + buttonId; }

  /** Re-read the deck after it changes. Keeps values of unchanged tiles. */
  reload() {
    const next = new Map();
    for (const page of this.getDeck().pages) {
      for (const b of page.buttons) {
        if (!b || !b.live || !registry.has(b.live.type)) continue;
        const key = TileManager.key(page.id, b.id);
        const old = this.tiles.get(key);
        const same = old && JSON.stringify(old.live) === JSON.stringify(b.live);
        next.set(key, same ? old : { live: b.live, nextAt: 0, busy: false, value: null });
      }
    }
    for (const key of this.tiles.keys()) if (!next.has(key)) this.onChange(key, null);
    this.tiles = next;
  }

  values() {
    const out = {};
    for (const [key, t] of this.tiles) if (t.value) out[key] = t.value;
    return out;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 1000);
    this.tick();
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  /** Force-refresh one tile soon (e.g. after its button ran). */
  poke(key) { const t = this.tiles.get(key); if (t) t.nextAt = 0; }
  pokeAll() { for (const t of this.tiles.values()) t.nextAt = 0; }

  tick() {
    const now = Date.now();
    const ctx = this.getCtx();
    for (const [key, t] of this.tiles) {
      if (t.busy || now < t.nextAt) continue;
      const p = registry.get(t.live.type);
      const interval = Math.max(p.minInterval || 1, Number(t.live.interval) || p.defaultInterval || 5) * 1000;
      t.nextAt = now + interval;
      t.busy = true;
      const params = this.expandVars(t.live, ctx.vars);
      Promise.resolve()
        .then(() => p.read(params, ctx))
        .catch((err) => ({ value: '!', sub: err.message.slice(0, 40), state: 'bad' }))
        .then((value) => {
          t.busy = false;
          if (this.tiles.get(key) !== t) return; // removed meanwhile
          if (JSON.stringify(value) === JSON.stringify(t.value)) return;
          t.value = value;
          this.onChange(key, value);
        });
    }
  }
}

module.exports = { TileManager, describe };
