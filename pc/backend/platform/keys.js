'use strict';
// Parses shortcut strings like "ctrl+shift+p" or chords like "ctrl+k ctrl+s"
// into Windows virtual-key codes.

const VK = {
  backspace: 0x08, tab: 0x09, enter: 0x0d, return: 0x0d, shift: 0x10, ctrl: 0x11, control: 0x11,
  alt: 0x12, menu: 0x12, pause: 0x13, capslock: 0x14, esc: 0x1b, escape: 0x1b, space: 0x20,
  pageup: 0x21, pgup: 0x21, pagedown: 0x22, pgdn: 0x22, end: 0x23, home: 0x24,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28, printscreen: 0x2c, prtsc: 0x2c,
  insert: 0x2d, ins: 0x2d, delete: 0x2e, del: 0x2e,
  win: 0x5b, windows: 0x5b, meta: 0x5b, super: 0x5b, cmd: 0x5b, apps: 0x5d, contextmenu: 0x5d,
  num0: 0x60, num1: 0x61, num2: 0x62, num3: 0x63, num4: 0x64, num5: 0x65, num6: 0x66,
  num7: 0x67, num8: 0x68, num9: 0x69, multiply: 0x6a, add: 0x6b, subtract: 0x6d,
  decimal: 0x6e, divide: 0x6f, numlock: 0x90, scrolllock: 0x91,
  lshift: 0xa0, rshift: 0xa1, lctrl: 0xa2, rctrl: 0xa3, lalt: 0xa4, ralt: 0xa5,
  volumemute: 0xad, mute: 0xad, volumedown: 0xae, volumeup: 0xaf,
  medianext: 0xb0, mediaprev: 0xb1, mediastop: 0xb2, mediaplaypause: 0xb3, playpause: 0xb3,
  ';': 0xba, semicolon: 0xba, '=': 0xbb, equals: 0xbb, plus: 0xbb, ',': 0xbc, comma: 0xbc,
  '-': 0xbd, minus: 0xbd, '.': 0xbe, period: 0xbe, '/': 0xbf, slash: 0xbf,
  '`': 0xc0, backtick: 0xc0, grave: 0xc0, '[': 0xdb, '\\': 0xdc, backslash: 0xdc,
  ']': 0xdd, "'": 0xde, quote: 0xde,
};
for (let i = 1; i <= 24; i++) VK['f' + i] = 0x6f + i; // F1 = 0x70
for (let c = 0; c < 26; c++) VK[String.fromCharCode(97 + c)] = 0x41 + c;
for (let d = 0; d <= 9; d++) VK[String(d)] = 0x30 + d;

/** "ctrl+k ctrl+s" -> [[0x11,0x4b],[0x11,0x53]] */
function parseShortcut(str) {
  if (typeof str !== 'string' || !str.trim()) throw new Error('No keys given');
  return str.trim().split(/\s+/).map((combo) => {
    // allow "ctrl++" for the plus key
    const parts = combo.toLowerCase().replace(/\+\+$/, '+plus').split('+').filter(Boolean);
    return parts.map((p) => {
      if (!(p in VK)) throw new Error(`Unknown key "${p}"`);
      return VK[p];
    });
  });
}

module.exports = { VK, parseShortcut };
