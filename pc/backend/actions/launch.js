'use strict';
const { openTarget } = require('../platform');

module.exports = {
  type: 'launch',
  name: 'Open app / file / folder',
  icon: '🚀',
  help: 'An app name on PATH (code, notepad, explorer), a full path to an .exe, a file or folder, or a URI like spotify: or ms-settings:',
  fields: [
    { key: 'target', label: 'App, file or folder', type: 'text', placeholder: 'C:\\Program Files\\App\\app.exe', required: true },
    { key: 'args', label: 'Arguments (optional)', type: 'text', placeholder: '' },
  ],
  async run({ target, args }) {
    await openTarget(target, args);
    return {};
  },
};
