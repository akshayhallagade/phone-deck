'use strict';
const portOf = (u) => { try { const x = new URL(u); return x.port ? ':' + x.port : x.host; } catch { return u; } };
module.exports = {
  type: 'http',
  name: 'Website / dev server up?',
  icon: '📡',
  minInterval: 2,
  defaultInterval: 5,
  help: 'Green when the URL answers, red when it does not. Handy for localhost dev servers.',
  fields: [{ key: 'url', label: 'URL to check', type: 'text', placeholder: 'http://localhost:3000', required: true }],
  async read({ url }) {
    const started = Date.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2500), redirect: 'manual' });
      const ms = Date.now() - started;
      return { value: 'UP', sub: `${res.status} · ${ms}ms`, state: res.status < 500 ? 'ok' : 'warn', port: portOf(url), ms, code: res.status };
    } catch {
      return { value: 'DOWN', state: 'bad', port: portOf(url) };
    }
  },
};
