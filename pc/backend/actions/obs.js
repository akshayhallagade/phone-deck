'use strict';
// Deck button for OBS Studio (uses the agent's OBS connection, see backend/obs.js).
const { getShared } = require('../obs');

module.exports = {
  type: 'obs',
  name: 'OBS Studio',
  icon: '🎬',
  help: 'Needs OBS open with Tools > WebSocket Server Settings > Enable server.',
  fields: [
    {
      key: 'op', label: 'Action', type: 'select', default: 'record',
      options: [
        { value: 'record', label: 'Record' },
        { value: 'recpause', label: 'Pause rec' },
        { value: 'stream', label: 'Stream' },
        { value: 'vcam', label: 'Virtual cam' },
        { value: 'scene', label: 'Scene' },
        { value: 'mute', label: 'Mute source' },
      ],
    },
    { key: 'name', label: 'Name of the scene or audio source', type: 'text', placeholder: 'Scene' },
  ],
  async run({ op, name }) {
    const obs = getShared();
    if (!obs) throw new Error('OBS is not set up');
    if ((op === 'scene' || op === 'mute') && !name) throw new Error('Enter the scene or source name');
    await obs.op(op, name);
    return {};
  },
};
