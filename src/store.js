'use strict';
// Persists settings, the button deck and paired phones as JSON files in the
// data folder (%APPDATA%\PhoneDeck on Windows).

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const DATA_DIR = process.env.PHONEDECK_DATA
  || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'PhoneDeck');
const DEFAULT_DECK = path.join(__dirname, '..', 'defaults', 'deck.json');

const DEFAULT_SETTINGS = {
  port: 8765,
  projectDir: '',
  terminal: 'auto', // auto | wt | cmd
};

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

const files = {
  settings: path.join(DATA_DIR, 'settings.json'),
  deck: path.join(DATA_DIR, 'deck.json'),
  clients: path.join(DATA_DIR, 'clients.json'),
};

function loadDefaultDeck() {
  return readJson(DEFAULT_DECK, { version: 1, grid: { cols: 4, rows: 5 }, pages: [] });
}

const store = {
  dataDir: DATA_DIR,

  getSettings() { return { ...DEFAULT_SETTINGS, ...readJson(files.settings, {}) }; },
  saveSettings(patch) {
    const next = { ...this.getSettings(), ...patch };
    writeJson(files.settings, next);
    return next;
  },

  getDeck() {
    let deck = readJson(files.deck, null);
    if (!deck) { deck = loadDefaultDeck(); writeJson(files.deck, deck); }
    return deck;
  },
  saveDeck(deck) {
    validateDeck(deck);
    writeJson(files.deck, deck);
    return deck;
  },
  resetDeck() { const d = loadDefaultDeck(); writeJson(files.deck, d); return d; },

  // Paired phones: tokens are stored only as SHA-256 hashes.
  listClients() { return readJson(files.clients, []); },
  addClient(name) {
    const token = crypto.randomBytes(32).toString('base64url');
    const clients = this.listClients();
    const client = { id: crypto.randomUUID(), name: String(name || 'Phone').slice(0, 60), hash: hash(token), createdAt: new Date().toISOString(), lastSeen: null };
    clients.push(client);
    writeJson(files.clients, clients);
    return { token, client };
  },
  findClientByToken(token) {
    if (!token) return null;
    const h = hash(token);
    return this.listClients().find((c) => safeEqual(c.hash, h)) || null;
  },
  touchClient(id) {
    const clients = this.listClients();
    const c = clients.find((x) => x.id === id);
    if (c) { c.lastSeen = new Date().toISOString(); writeJson(files.clients, clients); }
  },
  removeClient(id) {
    writeJson(files.clients, this.listClients().filter((c) => c.id !== id));
  },
};

function hash(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function safeEqual(a, b) {
  const A = Buffer.from(a); const B = Buffer.from(b);
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}

function validateDeck(deck) {
  if (!deck || typeof deck !== 'object') throw new Error('Deck must be an object');
  if (!Array.isArray(deck.pages) || deck.pages.length === 0) throw new Error('Deck needs at least one page');
  const cols = deck.grid?.cols; const rows = deck.grid?.rows;
  if (!(cols >= 1 && cols <= 8 && rows >= 1 && rows <= 10)) throw new Error('Grid must be 1-8 columns and 1-10 rows');
  for (const p of deck.pages) {
    if (!p.id || !Array.isArray(p.buttons)) throw new Error('Each page needs an id and buttons');
  }
  if (JSON.stringify(deck).length > 2_000_000) throw new Error('Deck is too large');
}

module.exports = store;
