'use strict';
// Line icons (24px grid, 1.8 stroke) in the Terminal design style.
// A button's "icon" is either one of these names or any emoji/text.
const ICONS = {
  play: 'M7 4l13 8-13 8z',
  pause: 'M7 5h3v14H7z M14 5h3v14h-3z',
  stop: 'M6 6h12v12H6z',
  next: 'M5 5l10 7-10 7z M19 5v14',
  prev: 'M19 5L9 12l10 7z M5 5v14',
  zap: 'M13 2L4 14h7l-1 8 9-12h-7z',
  flask: 'M9 3h6 M10 3v6L5 19a1 1 0 0 0 1 2h12a1 1 0 0 0 1-2l-5-10V3 M7.5 15h9',
  git: 'M6 3v12 M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M18 9a9 9 0 0 1-9 9',
  code: 'M8 6l-6 6 6 6 M16 6l6 6-6 6',
  terminal: 'M4 17l6-6-6-6 M12 19h8',
  save: 'M5 3h11l3 3v15H5z M8 3v5h7 M8 21v-7h8v7',
  upload: 'M12 16V4 M7 9l5-5 5 5 M4 20h16',
  download: 'M12 4v12 M7 11l5 5 5-5 M4 20h16',
  bug: 'M8 7a4 4 0 0 1 8 0v1H8z M6 10h12v4a6 6 0 0 1-12 0z M3 13h3 M18 13h3 M4 8l3 2 M20 8l-3 2 M4 19l3-2 M20 19l-3-2',
  layers: 'M12 3l9 5-9 5-9-5z M3 13l9 5 9-5',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M21 21l-5-5',
  container: 'M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10',
  image: 'M4 5h16v14H4z M4 15l5-5 4 4 3-3 4 4 M15 9h.01',
  logs: 'M5 4h14v16H5z M8 8h8 M8 12h8 M8 16h4',
  restart: 'M4 12a8 8 0 1 0 3-6.2 M4 4v4h4',
  broom: 'M14 4l6 6 M12 6l6 6-7 7-6-6z M5 13l-2 8 8-2',
  power: 'M12 3v8 M7 6a8 8 0 1 0 10 0',
  logout: 'M10 4H5v16h5 M15 8l4 4-4 4 M19 12H9',
  battery: 'M3 7h15v10H3z M21 10v4 M6 10v4 M9 10v4',
  snow: 'M12 3v18 M4.5 7.5l15 9 M19.5 7.5l-15 9',
  timer: 'M12 22a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M12 10v4l2 2 M10 2h4',
  mic: 'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 11a7 7 0 0 0 14 0 M12 18v3',
  micoff: 'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 11a7 7 0 0 0 14 0 M12 18v3 M4 3l16 18',
  video: 'M3 7h12v10H3z M15 11l6-4v10l-6-4',
  hand: 'M8 12V5a1.5 1.5 0 0 1 3 0v6 M11 10V3.5a1.5 1.5 0 0 1 3 0V10 M14 10V5a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7 6 6 0 0 1-5-3l-2.5-4a1.5 1.5 0 0 1 2.5-1.5L8 14',
  share: 'M3 5h18v12H3z M12 14V8 M9 11l3-3 3 3 M8 21h8',
  hangup: 'M3 14c5-5 13-5 18 0l-2 3-3-1v-3c-2-1-6-1-8 0v3l-3 1z',
  moon: 'M20 14A8 8 0 1 1 10 4a6 6 0 0 0 10 10z',
  coffee: 'M4 9h12v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z M16 11h2a2 2 0 0 1 0 4h-2 M8 3v3 M12 3v3',
  camera: 'M4 8h3l2-3h6l2 3h3v12H4z M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  lock: 'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4',
  'mic-off': 'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 11a7 7 0 0 0 14 0 M12 18v3 M3 3l18 18',
  volume: 'M4 9h4l5-4v14l-5-4H4z M16 9a4 4 0 0 1 0 6 M19 6a8 8 0 0 1 0 12',
  'volume-low': 'M4 9h4l5-4v14l-5-4H4z M16 9a4 4 0 0 1 0 6',
  'volume-x': 'M4 9h4l5-4v14l-5-4H4z M17 9l5 6 M22 9l-5 6',
  music: 'M9 18V5l11-2v13 M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0z M20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  headphones: 'M4 18v-6a8 8 0 0 1 16 0v6 M4 15h4v6H4z M16 15h4v6h-4z',
  arrow: 'M5 12h14 M13 6l6 6-6 6',
  back: 'M19 12H5 M11 6l-6 6 6 6',
  undo: 'M9 14L4 9l5-5 M4 9h11a5 5 0 0 1 0 10h-3',
  redo: 'M15 14l5-5-5-5 M20 9H9a5 5 0 0 0 0 10h3',
  check: 'M5 12l5 5 9-10',
  x: 'M6 6l12 12 M18 6L6 18',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13',
  message: 'M4 5h16v11H9l-5 4z',
  grid: 'M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z',
  qr: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h3v3h-3z M18 18h3v3h-3z M6 6h1v1H6z M17 6h1v1h-1z M6 17h1v1H6z',
  refresh: 'M20 11a8 8 0 1 0-2 6 M20 4v7h-7',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1 M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M12 2v2 M12 20v2 M4 12H2 M22 12h-2 M5 5l1.5 1.5 M17.5 17.5L19 19 M5 19l1.5-1.5 M17.5 6.5L19 5',
  move: 'M12 3v18 M3 12h18 M9 6l3-3 3 3 M9 18l3 3 3-3 M6 9l-3 3 3 3 M18 9l3 3-3 3',
  edit: 'M4 20h4L19 9l-4-4L4 16z',
  phone: 'M7 2h10v20H7z M11 18h2',
  folder: 'M3 6h6l2 2h10v11H3z',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M3 12h18 M12 3a14 14 0 0 1 0 18 M12 3a14 14 0 0 0 0 18',
  cpu: 'M7 7h10v10H7z M10 3v4 M14 3v4 M10 17v4 M14 17v4 M3 10h4 M3 14h4 M17 10h4 M17 14h4',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3 2',
  star: 'M12 3l2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.4 6.5 20.3l1-6.2L3 9.7l6.2-.9z',
  box: 'M12 3l9 5v8l-9 5-9-5V8z M3 8l9 5 9-5 M12 13v8',
  sidebar: 'M4 4h16v16H4z M9 4v16',
  split: 'M4 4h16v16H4z M12 4v16',
  copy: 'M8 8h12v12H8z M4 16V4h12',
  clipboard: 'M8 4h8v3H8z M6 5H5v16h14V5h-1',
  monitor: 'M3 4h18v12H3z M8 20h8 M12 16v4',
  alert: 'M12 3l10 18H2z M12 10v4 M12 17h.01',
  book: 'M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4z M20 4h-6a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z',
  smile: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M8 14a5 5 0 0 0 8 0 M9 9h.01 M15 9h.01',
  home: 'M3 11l9-8 9 8 M5 9v12h14V9',
  switch: 'M4 7h13l-3-3 M20 17H7l3 3',
  plus: 'M12 5v14 M5 12h14',
  pin: 'M12 17v5 M8 3h8l-1 6 3 4H6l3-4z',
  list: 'M5 4h14v16H5z M8 8h8 M8 12h8 M8 16h5',
  rocket: 'M5 15c-1 1-2 4-2 6 2 0 5-1 6-2 M9 15l-3-3c1-4 5-9 12-9 0 7-5 11-9 12z M14 10h.01',
  diff: 'M12 4v8 M8 8h8 M8 18h8',
  bot: 'M5 8h14v11H5z M12 4v4 M9 13h.01 M15 13h.01 M3 12v4 M21 12v4',
  sliders: 'M4 6h10 M18 6h2 M4 12h4 M12 12h8 M4 18h12 M16 4v4 M10 10v4 M18 16v4',
  drag: 'M9 6h.01 M15 6h.01 M9 12h.01 M15 12h.01 M9 18h.01 M15 18h.01',
  wifi: 'M2 9a15 15 0 0 1 20 0 M5 13a10 10 0 0 1 14 0 M8.5 16.5a5 5 0 0 1 7 0 M12 20h.01',
};

function iconSvg(name, size = 22, stroke = 1.8) {
  const d = ICONS[name];
  if (!d) return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', stroke);
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}
