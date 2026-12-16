'use strict';
const { runCaptured } = require('../platform');

module.exports = {
  type: 'command',
  name: 'Command output',
  icon: '💻',
  minInterval: 5,
  defaultInterval: 30,
  help: 'Runs the command every few seconds and shows the first line of output (second line becomes the small text).',
  fields: [
    { key: 'command', label: 'Command', type: 'text', placeholder: 'node -v', required: true },
    { key: 'cwd', label: 'Working folder', type: 'text', placeholder: '{projectDir}' },
  ],
  async read({ command, cwd }) {
    if ((cwd || '').includes('{projectDir}')) return { value: '—', sub: 'set project folder' };
    const res = await runCaptured(command, cwd || undefined, 15000);
    const lines = (res.stdout || res.stderr).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return {
      value: (lines[0] || '(empty)').slice(0, 24),
      sub: (lines[1] || '').slice(0, 30),
      state: res.code === 0 ? undefined : 'bad',
    };
  },
};
