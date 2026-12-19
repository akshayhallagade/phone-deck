// Quick settings page: Wi-Fi / Bluetooth / hotspot (backend/platform/quick.ps1), on a helper of its own,
// so a slow Bluetooth read never holds up the live stats on the main helper.
const { LineHelper } = require('./platform');

function createQuick() {
  let q = null; // started the first time the page asks
  const call = (...a) => { q = q || new LineHelper('winhub.ps1', 'winhub-quick'); return q.call(...a); };
  let bt = { list: null, at: 0, busy: false };
  const btRefresh = () => { // the device list takes a few seconds: refresh it in the background, at most every 20 s
    if (bt.busy || Date.now() - bt.at < 20000) return;
    bt.busy = true;
    call('qbt').then((l) => { bt = { list: Array.isArray(l) ? l : [], at: Date.now(), busy: false }; }, () => { bt.busy = false; bt.at = Date.now(); });
  };
  async function op(m) {
    switch (m.op) {
      case 'quickstate': { const s = await call('qstate'); btRefresh(); if (s.bt) s.bt.devices = bt.list; return s; }
      case 'quickbton': { const s = await call('qbton'); bt.at = 0; btRefresh(); return s; } // on only: never off
      case 'quickhotspot': return call('qhotspot', m.on ? 1 : 0);
      default: throw new Error('Unknown quick setting');
    }
  }
  return { op, stop: () => q?.stop?.() };
}

module.exports = { createQuick };
