'use strict';
const { runCaptured, runInTerminal } = require('../platform');

const MAX_OUTPUT = 16000;

module.exports = {
  type: 'command',
  name: 'Run command / script',
  icon: '💻',
  help: 'Runs with cmd.exe. Use {projectDir} for the project folder set in Settings. '
    + '"Show output on phone" runs hidden and sends the result back; "New terminal window" opens a window on the PC and leaves it open.',
  fields: [
    { key: 'command', label: 'Command', type: 'textarea', placeholder: 'git status', required: true },
    { key: 'cwd', label: 'Working folder', type: 'text', placeholder: '{projectDir}' },
    {
      key: 'mode', label: 'Where to run', type: 'select', default: 'output',
      options: [
        { value: 'output', label: 'Show output on phone' },
        { value: 'terminal', label: 'New terminal window on PC' },
        { value: 'silent', label: 'Silent (no output)' },
      ],
    },
  ],
  async run({ command, cwd, mode = 'output' }, ctx) {
    if (/\{projectDir\}/.test(command + (cwd || ''))) {
      throw new Error('Set your project folder in Settings first');
    }
    if (mode === 'terminal') {
      await runInTerminal(command, cwd, ctx.dataDir, ctx.settings.terminal);
      return { message: 'Opened in terminal' };
    }
    const res = await runCaptured(command, cwd);
    let output = (res.stdout + (res.stderr ? (res.stdout ? '\n' : '') + res.stderr : '')).trim();
    if (output.length > MAX_OUTPUT) output = output.slice(0, MAX_OUTPUT) + '\n… (output truncated)';
    const ok = res.code === 0;
    if (mode === 'silent') {
      if (!ok) throw new Error(`Exited with ${res.code}`);
      return {};
    }
    return {
      ok,
      message: ok ? 'Done' : `Exited with ${res.code}`,
      output: { title: command, text: output || '(no output)', code: res.code },
    };
  },
};
