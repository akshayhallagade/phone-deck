'use strict';
const { input } = require('../platform');
const { parseShortcut } = require('../platform/keys');

module.exports = {
  type: 'hotkey',
  name: 'Keyboard shortcut',
  icon: '⌨️',
  help: 'Examples: ctrl+shift+p, win+shift+s, alt+tab, f5. Separate chord steps with a space: ctrl+k ctrl+s',
  fields: [
    { key: 'keys', label: 'Keys', type: 'text', placeholder: 'ctrl+shift+p', required: true },
  ],
  async run({ keys }) {
    const steps = parseShortcut(keys);
    for (const combo of steps) await input.combo(combo);
    return {};
  },
};
