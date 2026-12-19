'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { mergeStart } = require('../backend/hub');

const G = (name, apps) => ({ type: 'group', name, apps });
const A = (id) => ({ type: 'app', id });
const show = (l) => l.map((x) => (x.type === 'group' ? `${x.name}[${x.apps}]` : x.id)).join(' ');

test('mergeStart follows Start pins into the saved folders', () => {
  const saved = [G('Web', ['edge', 'brave']), A('chrome'), G('Games', ['steam', 'ea'])];
  // same pins: no change
  assert.strictEqual(show(mergeStart(saved, ['edge', 'brave', 'chrome', 'steam', 'ea'])), 'Web[edge,brave] chrome Games[steam,ea]');
  // new pin added inside a folder in Start joins it; a new pin outside stays single
  assert.strictEqual(show(mergeStart(saved, ['edge', 'firefox', 'brave', 'chrome', 'steam', 'ea', 'vlc'])), 'Web[edge,firefox,brave] chrome Games[steam,ea] vlc');
  // unpinned in Start: gone; folder emptied: gone
  assert.strictEqual(show(mergeStart(saved, ['chrome', 'steam'])), 'chrome Games[steam]');
  // a member dragged out of its folder to elsewhere becomes single; order follows Start
  assert.strictEqual(show(mergeStart(saved, ['edge', 'chrome', 'brave', 'steam', 'ea'])), 'Web[edge] chrome brave Games[steam,ea]');
  // folders move with Start's order
  assert.strictEqual(show(mergeStart(saved, ['steam', 'ea', 'edge', 'brave', 'chrome'])), 'Games[steam,ea] Web[edge,brave] chrome');
});
