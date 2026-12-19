'use strict';
module.exports = {
  type: 'clock',
  name: 'Clock',
  icon: '🕒',
  minInterval: 1,
  defaultInterval: 1,
  fields: [{ key: 'seconds', label: 'Show seconds', type: 'checkbox' }],
  read({ seconds }) {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return {
      value: `${pad(d.getHours())}:${pad(d.getMinutes())}${seconds ? ':' + pad(d.getSeconds()) : ''}`,
      sub: d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }),
    };
  },
};
