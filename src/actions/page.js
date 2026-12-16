'use strict';
// Handled on the phone: switches the visible page (useful as a "folder").
module.exports = {
  type: 'page',
  name: 'Go to page',
  icon: '📂',
  clientSide: true,
  fields: [
    { key: 'page', label: 'Page', type: 'page', required: true },
  ],
  async run() { return {}; },
};
