'use strict';
const os = require('os');

module.exports = {
  type: 'memory',
  name: 'Memory usage',
  icon: '🧮',
  minInterval: 2,
  defaultInterval: 5,
  fields: [],
  read() {
    const used = os.totalmem() - os.freemem();
    const pct = Math.round((100 * used) / os.totalmem());
    return {
      value: pct + '%',
      sub: (used / 2 ** 30).toFixed(1) + ' / ' + (os.totalmem() / 2 ** 30).toFixed(0) + ' GB',
      state: pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : 'ok',
      level: pct / 100,
    };
  },
};
