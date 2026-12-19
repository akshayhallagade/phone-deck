'use strict';
// OBS Studio through its built-in WebSocket server (obs-websocket v5, OBS 28+).
// Turn it on in OBS: Tools > WebSocket Server Settings > Enable. Phone Deck keeps
// the address and password in %APPDATA%\PhoneDeck\obs.json and never sends the
// password back to a phone.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const SUBS = 4 | 8 | 64; // Scenes, Inputs, Outputs events
const sha = (s) => crypto.createHash('sha256').update(s).digest('base64');

class Obs {
  constructor({ dataDir, onState }) {
    this.file = path.join(dataDir, 'obs.json');
    this.onState = onState || (() => {});
    this.cfg = this.load();
    this.ws = null; this.ready = null; this.ok = false;
    this.pending = new Map(); this.seq = 0;
    this.lastError = '';
    this.state = { scenes: [], scene: '', rec: { active: false, paused: false, ms: 0 }, stream: { active: false, ms: 0 }, vcam: false, audio: [] };
  }

  load() {
    try { const c = JSON.parse(fs.readFileSync(this.file, 'utf8')); return { url: c.url || 'ws://127.0.0.1:4455', password: c.password || '' }; } catch { return { url: 'ws://127.0.0.1:4455', password: '' }; }
  }
  configure({ url, password }) {
    if (url !== undefined) {
      if (!/^wss?:\/\/[\w.-]+(:\d+)?\/?$/.test(String(url))) throw new Error('Address looks like ws://127.0.0.1:4455');
      this.cfg.url = String(url);
    }
    if (password !== undefined) this.cfg.password = String(password);
    fs.writeFileSync(this.file, JSON.stringify(this.cfg, null, 2));
    this.close();
    return this.status();
  }
  status() {
    return { connected: this.ok, url: this.cfg.url, hasPassword: !!this.cfg.password, error: this.ok ? '' : this.lastError, ...this.state };
  }

  close() {
    const ws = this.ws;
    this.ws = null; this.ready = null; this.ok = false;
    for (const p of this.pending.values()) p.reject(new Error('OBS disconnected'));
    this.pending.clear();
    if (ws) { try { ws.terminate(); } catch { /* gone */ } }
  }

  connect() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      let ws;
      try { ws = new WebSocket(this.cfg.url, 'obswebsocket.json', { handshakeTimeout: 3000 }); } catch (err) { reject(err); return; }
      this.ws = ws;
      const fail = (msg) => { this.lastError = msg; reject(new Error(msg)); this.close(); };
      const timer = setTimeout(() => fail('OBS did not answer. Is OBS open with its WebSocket server on?'), 4000);
      ws.on('error', (err) => { clearTimeout(timer); if (this.ws !== ws) return; fail(/ECONNREFUSED/.test(err.message) ? 'OBS is not running, or its WebSocket server is off' : err.message); });
      ws.on('close', (code) => {
        clearTimeout(timer);
        if (this.ws !== ws) return; // an old connection closing after a reconnect
        if (code === 4009) this.lastError = 'Wrong OBS WebSocket password';
        else if (this.ok) this.lastError = 'OBS closed. Open it again and Phone Deck reconnects by itself.';
        for (const p of this.pending.values()) p.reject(new Error('OBS disconnected'));
        this.pending.clear();
        const was = this.ok;
        this.ws = null; this.ready = null; this.ok = false;
        if (was) this.onState(this.status());
        reject(new Error(this.lastError || 'OBS closed the connection'));
      });
      ws.on('message', (raw) => {
        if (this.ws !== ws) return;
        let m; try { m = JSON.parse(raw); } catch { return; }
        if (m.op === 0) { // Hello
          const d = { rpcVersion: 1, eventSubscriptions: SUBS };
          const a = m.d.authentication;
          if (a) {
            if (!this.cfg.password) { clearTimeout(timer); fail('OBS asks for a password: enter it in Phone Deck'); return; }
            d.authentication = sha(sha(this.cfg.password + a.salt) + a.challenge);
          }
          ws.send(JSON.stringify({ op: 1, d }));
        } else if (m.op === 2) { // Identified
          clearTimeout(timer);
          this.ok = true; this.lastError = '';
          resolve();
          this.refresh().catch(() => {});
        } else if (m.op === 7) {
          const p = this.pending.get(m.d.requestId);
          if (!p) return;
          this.pending.delete(m.d.requestId);
          if (m.d.requestStatus.result) p.resolve(m.d.responseData || {});
          else p.reject(new Error(m.d.requestStatus.comment || 'OBS error ' + m.d.requestStatus.code));
        } else if (m.op === 5) this.event(m.d.eventType, m.d.eventData || {});
      });
    });
    this.ready.catch(() => {});
    return this.ready;
  }

  async req(type, data) {
    await this.connect();
    const id = String(++this.seq);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error('OBS did not answer')); }, 5000);
      this.pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.ws.send(JSON.stringify({ op: 6, d: { requestType: type, requestId: id, requestData: data } }));
    });
  }

  async refresh() {
    const s = this.state;
    const sl = await this.req('GetSceneList');
    s.scenes = (sl.scenes || []).slice().sort((a, b) => b.sceneIndex - a.sceneIndex).map((x) => x.sceneName);
    s.scene = sl.currentProgramSceneName || '';
    await this.outputs();
    const il = await this.req('GetInputList');
    const audio = [];
    for (const inp of il.inputs || []) {
      try { const r = await this.req('GetInputMute', { inputName: inp.inputName }); audio.push({ name: inp.inputName, muted: !!r.inputMuted }); } catch { /* not an audio source */ }
    }
    s.audio = audio;
    this.onState(this.status());
  }

  async outputs() {
    const s = this.state;
    const r = await this.req('GetRecordStatus');
    s.rec = { active: !!r.outputActive, paused: !!r.outputPaused, ms: r.outputDuration || 0 };
    const st = await this.req('GetStreamStatus');
    s.stream = { active: !!st.outputActive, ms: st.outputDuration || 0 };
    try { s.vcam = !!(await this.req('GetVirtualCamStatus')).outputActive; } catch { s.vcam = false; }
  }

  event(type, d) {
    const s = this.state;
    switch (type) {
      case 'CurrentProgramSceneChanged': s.scene = d.sceneName; break;
      case 'SceneListChanged': case 'SceneNameChanged': case 'SceneCreated': case 'SceneRemoved': case 'InputCreated': case 'InputRemoved': case 'InputNameChanged': this.refresh().catch(() => {}); return;
      case 'InputMuteStateChanged': for (const a of s.audio) if (a.name === d.inputName) a.muted = d.inputMuted; break;
      // Ask OBS instead of trusting the event: "paused" events say outputActive=false while still recording.
      case 'RecordStateChanged': case 'StreamStateChanged': this.outputs().then(() => this.onState(this.status())).catch(() => {}); return;
      case 'VirtualcamStateChanged': s.vcam = !!d.outputActive; break;
      default: return;
    }
    this.onState(this.status());
  }

  /** Called every second while a phone watches: keeps timers fresh, reconnects when OBS comes back. */
  async tick() {
    if (!this.ok) { try { await this.connect(); } catch { /* still away */ } return; }
    if (this.state.rec.active || this.state.stream.active) { await this.outputs(); this.onState(this.status()); }
  }

  async op(op, arg) {
    switch (op) {
      case 'status': if (!this.ok) { try { await this.connect(); await this.refresh(); } catch { /* shown in status */ } } return this.status();
      case 'scene': await this.req('SetCurrentProgramScene', { sceneName: String(arg || '') }); break;
      case 'record': await this.req('ToggleRecord'); break;
      case 'recpause': await this.req('ToggleRecordPause'); break;
      case 'stream': {
        if (!this.state.stream.active) {
          // OBS shows a blocking error box on the PC when no stream service is set; say it on the phone instead.
          const sv = await this.req('GetStreamServiceSettings');
          const key = (sv.streamServiceSettings || {}).key;
          if (sv.streamServiceType !== 'whip_custom' && !key) throw new Error('Set up streaming in OBS first: Settings › Stream (service and stream key)');
        }
        await this.req('ToggleStream');
        break;
      }
      case 'vcam': await this.req('ToggleVirtualCam'); break;
      case 'mute': await this.req('ToggleInputMute', { inputName: String(arg || '') }); break;
      default: throw new Error('Unknown OBS action');
    }
    return { ok: true };
  }
}

let shared = null;
module.exports = { Obs, setShared: (o) => { shared = o; }, getShared: () => shared };
