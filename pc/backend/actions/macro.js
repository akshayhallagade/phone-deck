'use strict';
// Multi-step button. One step per line:
//   key ctrl+s          keyboard shortcut (same syntax as shortcut buttons)
//   text hello\n        type text (\n = Enter, \t = Tab)
//   enter               press Enter
//   wait 500            pause in milliseconds
//   run git pull        run a command hidden (in the project folder)
//   terminal npm test   run a command in a new terminal window
//   open https://...    open a website
//   launch code         open an app / file / folder
//   media playpause     playpause | next | prev | stop | volup | voldown | mute
//   page git            switch the phone to a page (done by the phone after the run)
//   # comment           ignored

const MAX_STEPS = 100;
const MAX_WAIT_TOTAL = 60_000;

function parseSteps(src) {
  const steps = [];
  String(src || '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) return;
    const m = /^(\S+)\s*(.*)$/.exec(line);
    const verb = m[1].toLowerCase();
    const arg = m[2];
    const where = `line ${i + 1}`;
    switch (verb) {
      case 'key': case 'keys': case 'hotkey': case 'press':
        if (!arg) throw new Error(`${where}: "key" needs keys, e.g. key ctrl+s`);
        steps.push({ type: 'hotkey', keys: arg }); break;
      case 'text': case 'type':
        steps.push({ type: 'text', text: arg.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\\\/g, '\\') }); break;
      case 'enter':
        steps.push({ type: 'hotkey', keys: 'enter' }); break;
      case 'wait': case 'sleep': case 'delay': {
        const ms = parseInt(arg, 10);
        if (!(ms >= 0)) throw new Error(`${where}: wait needs milliseconds, e.g. wait 500`);
        steps.push({ type: 'wait', ms }); break;
      }
      case 'run': case 'cmd':
        steps.push({ type: 'command', command: arg, mode: 'silent', cwd: '{projectDir}' }); break;
      case 'terminal':
        steps.push({ type: 'command', command: arg, mode: 'terminal', cwd: '{projectDir}' }); break;
      case 'open': case 'url':
        steps.push({ type: 'url', url: arg }); break;
      case 'launch': case 'app':
        steps.push({ type: 'launch', target: arg }); break;
      case 'page':
        steps.push({ type: 'page', page: arg }); break;
      case 'media':
        steps.push({ type: 'media', key: arg.toLowerCase() || 'playpause' }); break;
      default:
        throw new Error(`${where}: unknown step "${verb}"`);
    }
  });
  if (!steps.length) throw new Error('Macro has no steps');
  if (steps.length > MAX_STEPS) throw new Error(`Macro has more than ${MAX_STEPS} steps`);
  return steps;
}

module.exports = {
  type: 'macro',
  name: 'Macro (several steps)',
  icon: '🧩',
  help: 'One step per line: key ctrl+s · text hello\\n · enter · wait 500 · run git pull · terminal npm test · open https://… · launch code · media playpause · # comment',
  fields: [
    { key: 'steps', label: 'Steps', type: 'textarea', required: true, rows: 6,
      placeholder: 'key ctrl+s\nwait 300\nterminal npm test' },
    { key: 'stopOnError', label: 'Stop on first error', type: 'checkbox', default: true },
  ],
  parseSteps,
  async run({ steps: src, stopOnError = true }, ctx) {
    const { run } = require('./index'); // lazy: avoid require cycle
    const steps = parseSteps(src);
    // A step that needs {projectDir} falls back to the home folder when none is set.
    const vars = { ...ctx.vars, projectDir: ctx.vars.projectDir || ctx.vars.home };
    let waited = 0;
    const log = [];
    const started = Date.now();
    const label = (st) => ({ hotkey: 'key ' + st.keys, text: 'text', command: (st.mode === 'terminal' ? 'terminal ' : 'run ') + st.command,
      url: 'open ' + st.url, launch: 'launch ' + st.target, media: 'media ' + st.key }[st.type] || st.type);
    let failed = 0;
    for (const [i, step] of steps.entries()) {
      const n = String(i + 1).padStart(2, '0');
      if (step.type === 'page') { log.push(`${n} page ${step.page}  ok`); continue; }
      if (step.type === 'wait') {
        const ms = Math.min(step.ms, MAX_WAIT_TOTAL - waited);
        waited += ms;
        await new Promise((r) => setTimeout(r, ms));
        log.push(`${n} wait ${ms} ms`);
        continue;
      }
      const t0 = Date.now();
      try {
        await run(step, { ...ctx, vars });
        log.push(`${n} ${label(step)}  ok ${Date.now() - t0}ms`);
      } catch (err) {
        if (!stopOnError) { failed++; log.push(`${n} ${label(step)}  failed: ${err.message}`); continue; }
        log.push(`${n} ${label(step)}  failed: ${err.message}`, `stopped at step ${i + 1} of ${steps.length}`);
        return { ok: false, message: `Step ${i + 1} failed: ${err.message}`, output: { title: 'macro', text: log.join('\n'), code: 'step ' + (i + 1) } };
      }
    }
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    const okCount = steps.length - failed;
    log.push(`${okCount}/${steps.length} steps ok in ${secs}s`);
    const output = { title: 'macro', text: log.join('\n') };
    if (failed) return { ok: false, message: `${failed} step${failed === 1 ? '' : 's'} failed`, output: { ...output, code: failed + ' failed' } };
    return { message: `${steps.length} steps done`, output };
  },
};
