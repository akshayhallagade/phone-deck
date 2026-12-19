'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseShortcut } = require('../backend/platform/keys');

test('parses combos and chords', () => {
  assert.deepStrictEqual(parseShortcut('ctrl+shift+p'), [[0x11, 0x10, 0x50]]);
  assert.deepStrictEqual(parseShortcut('ctrl+k s'), [[0x11, 0x4b], [0x53]]);
  assert.deepStrictEqual(parseShortcut('win+.'), [[0x5b, 0xbe]]);
  assert.deepStrictEqual(parseShortcut('ctrl+`'), [[0x11, 0xc0]]);
  assert.deepStrictEqual(parseShortcut('F12'), [[0x7b]]);
});

test('rejects unknown keys', () => {
  assert.throws(() => parseShortcut('ctrl+banana'), /Unknown key/);
});

test('default deck shortcuts all parse', () => {
  const deck = require('../defaults/deck.json');
  for (const p of deck.pages) for (const b of p.buttons) {
    if (b && b.action.type === 'hotkey') assert.doesNotThrow(() => parseShortcut(b.action.keys), b.label);
  }
});

test('macro steps parse', () => {
  const { parseSteps } = require('../backend/actions/macro');
  const steps = parseSteps('# hi\nkey ctrl+s\nwait 300\ntext a\\nb\nenter\nterminal npm test\nopen github.com');
  assert.deepStrictEqual(steps.map((s) => s.type), ['hotkey', 'wait', 'text', 'hotkey', 'command', 'url']);
  assert.strictEqual(steps[2].text, 'a\nb');
  assert.throws(() => parseSteps('jump 3'), /unknown step/);
  assert.throws(() => parseSteps('# only a comment'), /no steps/);
});

test('default deck macros parse', () => {
  const { parseSteps } = require('../backend/actions/macro');
  const deck = require('../defaults/deck.json');
  for (const p of deck.pages) for (const b of p.buttons) {
    if (b && b.action.type === 'macro') assert.doesNotThrow(() => parseSteps(b.action.steps), b.label);
  }
});
