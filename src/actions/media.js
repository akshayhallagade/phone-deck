'use strict';
const { input } = require('../platform');
const { VK } = require('../platform/keys');

const KEYS = {
  playpause: VK.mediaplaypause,
  next: VK.medianext,
  prev: VK.mediaprev,
  stop: VK.mediastop,
  volup: VK.volumeup,
  voldown: VK.volumedown,
  mute: VK.volumemute,
};

module.exports = {
  type: 'media',
  name: 'Media / volume',
  icon: '🎵',
  fields: [
    {
      key: 'key', label: 'Control', type: 'select', default: 'playpause',
      options: [
        { value: 'playpause', label: 'Play / Pause' },
        { value: 'next', label: 'Next track' },
        { value: 'prev', label: 'Previous track' },
        { value: 'stop', label: 'Stop' },
        { value: 'volup', label: 'Volume up' },
        { value: 'voldown', label: 'Volume down' },
        { value: 'mute', label: 'Mute / unmute' },
      ],
    },
    { key: 'repeat', label: 'Repeat (e.g. 5 = five volume steps)', type: 'number', placeholder: '1' },
  ],
  async run({ key, repeat }) {
    const vk = KEYS[key];
    if (!vk) throw new Error('Unknown media control');
    const n = Math.min(Math.max(parseInt(repeat, 10) || 1, 1), 50);
    for (let i = 0; i < n; i++) await input.combo([vk]);
    return {};
  },
};
