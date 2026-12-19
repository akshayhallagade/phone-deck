'use strict';
const { input } = require('../platform');
const { VK } = require('../platform/keys');

module.exports = {
  type: 'text',
  name: 'Type text',
  icon: '📝',
  help: 'Types the text into whatever window is focused on the PC.',
  fields: [
    { key: 'text', label: 'Text', type: 'textarea', placeholder: 'console.log();', required: true },
    { key: 'enter', label: 'Press Enter after typing', type: 'checkbox' },
  ],
  async run({ text, enter }) {
    if (text) await input.text(text);
    if (enter) await input.combo([VK.enter]);
    return {};
  },
};
