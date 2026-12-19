'use strict';
const { runCaptured, IS_WIN } = require('../platform');

const COMMANDS = {
  lock: 'rundll32.exe user32.dll,LockWorkStation',
  sleep: 'rundll32.exe powrprof.dll,SetSuspendState 0,1,0',
  taskmgr: 'start "" taskmgr.exe',
  explorer: 'start "" explorer.exe',
  settings: 'start "" ms-settings:',
};

module.exports = {
  type: 'system',
  name: 'Windows',
  icon: '🪟',
  fields: [
    {
      key: 'op', label: 'Action', type: 'select', default: 'lock',
      options: [
        { value: 'lock', label: 'Lock PC' },
        { value: 'sleep', label: 'Sleep' },
        { value: 'taskmgr', label: 'Task Manager' },
        { value: 'explorer', label: 'File Explorer' },
        { value: 'settings', label: 'Windows Settings' },
      ],
    },
  ],
  async run({ op }) {
    if (!IS_WIN) throw new Error('Only supported on Windows');
    const cmd = COMMANDS[op];
    if (!cmd) throw new Error('Unknown Windows action');
    await runCaptured(cmd);
    return {};
  },
};
