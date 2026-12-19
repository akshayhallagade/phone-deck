'use strict';
const { runCaptured } = require('../platform');
const dayCache = new Map();

module.exports = {
  type: 'git',
  name: 'Git branch & changes',
  icon: '🌿',
  minInterval: 3,
  defaultInterval: 5,
  help: 'Shows the current branch and how many files changed. Green = clean, orange = uncommitted changes.',
  fields: [{ key: 'cwd', label: 'Repo folder', type: 'text', placeholder: '{projectDir}', default: '{projectDir}' }],
  async read({ cwd }) {
    if (!cwd || cwd.includes('{projectDir}')) return { value: '—', sub: 'set project folder' };
    const res = await runCaptured('git status --porcelain=v1 --branch', cwd, 10000);
    if (res.code !== 0) return { value: 'no repo', state: 'bad' };
    const lines = res.stdout.split(/\r?\n/).filter(Boolean);
    const head = (lines.shift() || '').replace(/^## /, '');
    const branch = head.split('...')[0].replace(/^No commits yet on /, '');
    const ahead = /ahead (\d+)/.exec(head)?.[1];
    const behind = /behind (\d+)/.exec(head)?.[1];
    const files = lines.slice(0, 6).map((l) => ({ s: l.slice(0, 2).trim().replace('??', 'A')[0] || 'M', f: l.slice(3).split(' -> ').pop() }));
    let add = 0; let del = 0;
    if (lines.length) {
      const st = await runCaptured('git diff HEAD --shortstat', cwd, 10000);
      add = Number(/(\d+) insertion/.exec(st.stdout)?.[1] || 0);
      del = Number(/(\d+) deletion/.exec(st.stdout)?.[1] || 0);
    }
    // commits per day for the last 14 days (git zone heatmap), refreshed at most every 10 minutes
    const cacheKey = cwd;
    let days = dayCache.get(cacheKey);
    if (!days || Date.now() - days.at > 600000) {
      const log = await runCaptured('git log --since=14.days --format=%cd --date=short', cwd, 10000);
      const counts = {};
      for (const d of log.stdout.split(/\r?\n/).filter(Boolean)) counts[d] = (counts[d] || 0) + 1;
      const list = [];
      for (let i = 13; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86400000);
        const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        list.push(counts[k] || 0);
      }
      days = { at: Date.now(), list };
      dayCache.set(cacheKey, days);
    }
    const parts = [];
    parts.push(lines.length ? `${lines.length} changed` : 'clean');
    if (ahead) parts.push('↑' + ahead);
    if (behind) parts.push('↓' + behind);
    return { value: branch, sub: parts.join(' '), state: lines.length ? 'warn' : 'ok',
      changed: lines.length, add, del, ahead: Number(ahead || 0), behind: Number(behind || 0), files, more: Math.max(0, lines.length - 6), days: days.list };
  },
};
