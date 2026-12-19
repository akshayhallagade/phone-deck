'use strict';
const os = require('os');

let last = snapshot();
function snapshot() {
  let idle = 0; let total = 0;
  for (const c of os.cpus()) {
    for (const v of Object.values(c.times)) total += v;
    idle += c.times.idle;
  }
  return { idle, total };
}

module.exports = {
  type: 'cpu',
  name: 'CPU usage',
  icon: '🧠',
  minInterval: 1,
  defaultInterval: 2,
  fields: [],
  read() {
    const now = snapshot();
    const total = now.total - last.total;
    const pct = total > 0 ? Math.round(100 * (1 - (now.idle - last.idle) / total)) : 0;
    last = now;
    return { value: pct + '%', state: pct >= 90 ? 'bad' : pct >= 70 ? 'warn' : 'ok', level: pct / 100 };
  },
};
