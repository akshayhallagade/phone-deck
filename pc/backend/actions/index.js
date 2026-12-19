'use strict';
// Action registry. Each action module describes its editor fields (so the
// phone UI can build a form for it) and a run() function. New integrations
// (OBS, Spotify, Discord, macros...) only need to add a module here.

const modules = [
  require('./hotkey'),
  require('./text'),
  require('./launch'),
  require('./url'),
  require('./command'),
  require('./media'),
  require('./system'),
  require('./macro'),
  require('./page'),
  require('./obs'),
];

const registry = new Map();
function register(mod) {
  if (!mod.type || !mod.name) throw new Error('Action module needs type and name');
  registry.set(mod.type, mod);
}
modules.forEach(register);

/** Public description sent to the phone (no functions). */
function describe() {
  return [...registry.values()].map(({ type, name, icon, fields, clientSide, help }) =>
    ({ type, name, icon, fields: fields || [], clientSide: !!clientSide, help: help || '' }));
}

/** Replace {projectDir}, {home} etc. in every string param. */
function expandVars(params, vars) {
  const out = {};
  for (const [k, v] of Object.entries(params || {})) {
    out[k] = typeof v === 'string'
      ? v.replace(/\{(\w+)\}/g, (m, name) => (name in vars && vars[name] ? vars[name] : m))
      : v;
  }
  return out;
}

async function run(action, ctx) {
  if (!action || !action.type) throw new Error('Button has no action');
  const mod = registry.get(action.type);
  if (!mod) throw new Error(`Unknown action type "${action.type}"`);
  if (mod.clientSide) return { message: '' };
  const params = expandVars(action, ctx.vars);
  return (await mod.run(params, ctx)) || {};
}

module.exports = { register, describe, run, expandVars };
