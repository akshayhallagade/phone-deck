'use strict';
const { openTarget } = require('../platform');

module.exports = {
  type: 'url',
  name: 'Open website',
  icon: '🌐',
  fields: [
    { key: 'url', label: 'URL', type: 'text', placeholder: 'https://github.com', required: true },
  ],
  async run({ url }) {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url;
    await openTarget(url);
    return {};
  },
};
