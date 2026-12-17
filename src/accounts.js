// Store accounts for the games library: Steam (official Web API key) and Epic (sign in once, like Heroic/Legendary do).
// Kept in %APPDATA%\PhoneDeck\accounts.json. Keys and tokens never leave this PC and never reach the phone or the log.
// ponytail: plain file in the user's own profile folder (like clients.json); Windows DPAPI encryption if this ever matters more
'use strict';
const fs = require('fs');
const path = require('path');

// Epic's own launcher client (public; the same one Legendary and Heroic use). Unofficial: Epic may change it.
const EPIC_ID = '34a02cf8f4414e29b15921876da36f9a';
const EPIC_SECRET = 'daafbccc737745039dffe53d94fc76cf';
const EPIC_LOGIN = 'https://www.epicgames.com/id/login?redirectUrl=' + encodeURIComponent(`https://www.epicgames.com/id/api/redirect?clientId=${EPIC_ID}&responseType=code`);
const EPIC_TOKEN = 'https://account-public-service-prod03.ol.epicgames.com/account/api/oauth/token';

// Epic's servers turn away anything that doesn't look like its launcher (403 before the code is even read)
const EPIC_UA = 'UELauncher/11.0.1-14907503+++Portal+Release-Live Windows/10.0.19041.1.256.64bit';
const get = async (url, opt = {}) => {
  const headers = /epicgames\.com\//.test(url) ? { 'User-Agent': EPIC_UA, ...opt.headers } : opt.headers;
  const r = await fetch(url, { ...opt, headers, signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error((j?.errorCode ? j.errorCode.split('.').pop() + ' · ' : '') + (j?.errorMessage || `HTTP ${r.status}`)); e.status = r.status; console.log('store api', new URL(url).host, r.status, j?.errorCode || ''); throw e; }
  return j;
};

function createAccounts({ dataDir, steamRoot }) {
  const file = path.join(dataDir, 'accounts.json');
  let A = (() => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { return {}; } })();
  const save = () => fs.writeFileSync(file, JSON.stringify(A));
  const cache = { steam: null, steamAt: 0, epic: null, epicAt: 0 };

  /** Every Steam account used on this PC, as SteamID64s (the key can read any of them whose game details are public). */
  // Only the Steam account signed in now (other people's accounts on this PC are left out); remembered for when Steam is closed.
  function steamId() {
    try {
      const out = String(require('child_process').execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam\\ActiveProcess', '/v', 'ActiveUser'], { windowsHide: true, timeout: 3000 }));
      const acc = parseInt((out.match(/0x([0-9a-f]+)/i) || [])[1] || '0', 16);
      if (acc && A.steam && A.steam.id !== String(76561197960265728n + BigInt(acc))) { A.steam.id = String(76561197960265728n + BigInt(acc)); save(); }
      if (acc) return [String(76561197960265728n + BigInt(acc))];
    } catch { /* Steam not installed */ }
    return A.steam?.id ? [A.steam.id] : null; // Steam closed: the account it last had
  }
  async function steamOwnedRaw(key, ids) {
    const seen = new Map(); let err;
    for (const id of ids || []) {
      try { for (const g of await steamOwnedOne(key, id)) seen.set(g.id, g); } catch (e) { err = err || e; if (/refused/.test(e.message)) throw e; }
    }
    // free games in your library that were never played: Steam's API leaves them out, so they're listed per account by hand
    for (const id of ids || []) for (const g of A.steam?.free?.[id] || []) if (!seen.has(g.id)) seen.set(g.id, g);
    if (!seen.size) throw err || new Error('Sign in to Steam on this PC first');
    return [...seen.values()];
  }
  async function steamOwnedOne(key, id) {
    const j = await get(`https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(key)}&steamid=${id}&include_appinfo=1&include_played_free_games=1&format=json`)
      .catch((e) => { throw new Error(e.status === 401 || e.status === 403 ? 'Steam refused that key' : 'Could not reach Steam'); });
    if (!j?.response?.games) throw new Error('Steam sent no games. In Steam › Profile › Privacy, set "Game details" to Public.');
    return j.response.games.map((g) => ({ id: String(g.appid), name: g.name }));
  }

  async function epicToken() {
    const e = A.epic; if (!e) return null;
    if (e.access && e.exp > Date.now() + 60000) return e.access;
    const t = await epicGrant(`grant_type=refresh_token&refresh_token=${encodeURIComponent(e.refresh)}&token_type=eg1`)
      .catch((err) => { if (err.status === 400) { delete A.epic; save(); } throw new Error('Epic sign-in expired. Connect Epic again.'); });
    return t.access_token;
  }
  async function epicGrant(body) {
    const t = await get(EPIC_TOKEN, { method: 'POST', body, headers: { Authorization: 'basic ' + Buffer.from(`${EPIC_ID}:${EPIC_SECRET}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' } });
    A.epic = { access: t.access_token, exp: Date.parse(t.expires_at), refresh: t.refresh_token, name: t.displayName, account: t.account_id, items: A.epic?.items || {} };
    save(); return t;
  }
  /** Every game you own on Epic: the library, then each item's title and cover from Epic's catalog (kept, asked once). */
  async function epicOwnedRaw() {
    const tok = await epicToken(); if (!tok) return [];
    const auth = { headers: { Authorization: 'bearer ' + tok } };
    const recs = []; let cursor = '';
    do {
      const j = await get('https://library-service.live.use1a.on.epicgames.com/library/api/public/items?includeMetadata=true' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), auth);
      recs.push(...(j.records || [])); cursor = j.responseMetadata?.nextCursor || '';
    } while (cursor && recs.length < 5000);
    const items = A.epic.items;
    for (const r of recs.filter((x) => x.appName && x.namespace !== 'ue' && x.sandboxType !== 'PRIVATE' && !(x.catalogItemId in items))) {
      try {
        const j = await get(`https://catalog-public-service-prod06.ol.epicgames.com/catalog/api/shared/namespace/${r.namespace}/bulk/items?id=${r.catalogItemId}&includeDLCDetails=true&includeMainGameDetails=true&country=US&locale=en-US`, auth);
        const it = j[r.catalogItemId];
        const img = (t) => it?.keyImages?.find((k) => k.type === t)?.url;
        items[r.catalogItemId] = it && !it.mainGameItem && it.categories?.some((c) => c.path === 'games')
          ? { n: it.title, cover: img('DieselGameBoxTall') || img('OfferImageTall'), hero: img('DieselGameBox') || img('OfferImageWide') } : { skip: 1 };
      } catch { break; } // offline or limited: the rest next time
    }
    save();
    return recs.filter((r) => items[r.catalogItemId]?.n).map((r) => ({ app: r.appName, ns: r.namespace, cat: r.catalogItemId, ...items[r.catalogItemId] }));
  }

  return {
    epicLoginUrl: EPIC_LOGIN,
    status: () => ({
      steam: { connected: !!A.steam, account: !!steamId(), count: cache.steam?.length },
      epic: { connected: !!A.epic, name: A.epic?.name, count: cache.epic?.length },
    }),
    /** Check, then keep. Throws a plain message the settings page shows. */
    async connect(store, val) {
      if (store === 'steam') {
        const key = String(val || '').trim(); if (!/^[0-9A-F]{32}$/i.test(key)) throw new Error('A Steam key is 32 letters and numbers');
        const id = steamId(); if (!id) throw new Error('Open Steam and sign in on this PC first');
        cache.steam = await steamOwnedRaw(key, id); cache.steamAt = Date.now();
        A.steam = { key, id: id[0] }; save(); return { count: cache.steam.length };
      }
      if (store === 'epic') {
        const code = (String(val || '').match(/[0-9a-f]{32}/i) || [])[0]; if (!code) throw new Error('Paste the authorizationCode Epic showed');
        await epicGrant(`grant_type=authorization_code&code=${code}&token_type=eg1`).catch((e) => { throw new Error((e.status === 400 ? 'Epic refused that code: ' : 'Could not reach Epic: ') + e.message); });
        // the list takes a while (one catalog ask per game): answer now, fill it in behind
        epicOwnedRaw().then((l) => { cache.epic = l; cache.epicAt = Date.now(); }).catch(() => {});
        return { name: A.epic?.name };
      }
      throw new Error('Unknown store');
    },
    disconnect(store) { delete A[store]; cache[store] = null; save(); },
    /** Owned games by store, refreshed every 30 min; null when that store isn't connected (Steam then falls back to its cache). */
    async owned(store) {
      if (!A[store]) return null;
      if (cache[store] && Date.now() - cache[store + 'At'] < 30 * 60000) return cache[store];
      try { cache[store] = store === 'steam' ? await steamOwnedRaw(A.steam.key, steamId()) : await epicOwnedRaw(); } catch { /* keep the last list */ }
      cache[store + 'At'] = Date.now(); return cache[store];
    },
  };
}

module.exports = { createAccounts };
