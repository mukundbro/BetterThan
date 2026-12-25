/* VeilStream — Unified Multi-Transport Signaling Layer
 * Supports:
 *  - 'peerjs'    : Free internet room codes via PeerJS Cloud broker (no backend needed!)
 *  - 'broadcast' : Same-browser multi-tab BroadcastChannel (zero internet, instant demo!)
 *  - 'ws'        : Self-hosted WebSocket signaling server (server.js)
 *  - 'manual'    : Zero-server copy/paste SDP offer & answer
 */
import { PEERJS_CDN, normalizeRoomCode } from './config.js';

let peerJsLoadPromise = null;

function loadPeerJS() {
  if (window.Peer) return Promise.resolve(window.Peer);
  if (peerJsLoadPromise) return peerJsLoadPromise;
  peerJsLoadPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = PEERJS_CDN;
    s.async = true;
    s.crossOrigin = 'anonymous';
    const timer = setTimeout(() => {
      reject(new Error('Timed out loading PeerJS from CDN. Try Local Tabs, WebSocket, or Manual mode.'));
    }, 10000);
    s.onload = () => {
      clearTimeout(timer);
      if (window.Peer) resolve(window.Peer);
      else reject(new Error('PeerJS script loaded but window.Peer is missing.'));
    };
    s.onerror = () => {
      clearTimeout(timer);
      peerJsLoadPromise = null;
      reject(new Error('Could not reach PeerJS CDN (offline or blocked). Switch to Local Tabs or WebSocket mode.'));
    };
    document.head.appendChild(s);
  });
  return peerJsLoadPromise;
}

function makePeerId() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return 'p_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function roomHostPeerId(roomCode) {
  return `veilstream-host-${normalizeRoomCode(roomCode).replace(/[^A-Z0-9]/g, '').toLowerCase()}`;
}

export class SignalingClient {
  constructor({ transport, roomCode, role, displayName, wsUrl, peerJsConfig, onEvent }) {
    this.transport = transport;
    this.roomCode = normalizeRoomCode(roomCode);
    this.role = role; // 'host' | 'viewer'
    this.displayName = displayName || (role === 'host' ? 'Host' : 'Viewer');
    this.wsUrl = wsUrl || this._defaultWsUrl();
    this.peerJsConfig = peerJsConfig || null;
    this.onEvent = onEvent || (() => {});
    this.peerId = role === 'host' ? `host-${makePeerId()}` : makePeerId();
    this.hostPeerId = null;

    // internals
    this._bc = null;
    this._ws = null;
    this._peer = null;
    this._dataConns = new Map(); // peerId -> DataConnection (PeerJS)
    this._pendingQueues = new Map(); // peerId -> queued messages before conn.open
    this._closed = false;
    this._heartbeat = null;
  }

  _defaultWsUrl() {
    if (location.protocol === 'file:') return 'ws://localhost:8080/ws';
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/ws`;
  }

  _emit(type, payload = {}) {
    if (!this._closed) this.onEvent(type, payload);
  }

  async connect() {
    if (this.transport === 'broadcast') return this._connectBroadcast();
    if (this.transport === 'ws') return this._connectWebSocket();
    if (this.transport === 'peerjs') return this._connectPeerJS();
    if (this.transport === 'manual') {
      this._emit('connected', { transport: 'manual', peerId: this.peerId });
      return;
    }
    throw new Error(`Unknown signaling transport: ${this.transport}`);
  }

  /* ---------- Transport 1: BroadcastChannel (zero-network multi-tab) ---------- */
  _connectBroadcast() {
    if (typeof BroadcastChannel === 'undefined') {
      throw new Error('BroadcastChannel is not supported in this browser.');
    }
    this._bc = new BroadcastChannel(`veilstream_room_${this.roomCode}`);
    this._bc.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg || msg.from === this.peerId) return;
      if (msg.to && msg.to !== this.peerId) return;
      this._handleMessage(msg);
    };

    this._emit('connected', { transport: 'broadcast', peerId: this.peerId });
    if (this.role === 'host') {
      this._bcSend({ kind: 'host-online', meta: { name: this.displayName } });
    } else {
      this._bcSend({ kind: 'join', meta: { name: this.displayName } });
      // Also announce periodically until host responds
      let tries = 0;
      this._heartbeat = setInterval(() => {
        if (this.hostPeerId || tries >= 6 || this._closed) {
          clearInterval(this._heartbeat);
          return;
        }
        tries++;
        this._bcSend({ kind: 'join', meta: { name: this.displayName } });
      }, 1500);
    }
  }

  _bcSend(payload) {
    if (!this._bc || this._closed) return;
    this._bc.postMessage({ ...payload, from: this.peerId });
  }

  /* ---------- Transport 2: Self-hosted WebSocket ---------- */
  _connectWebSocket() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.wsUrl);
      this._ws = ws;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { ws.close(); } catch {}
          reject(new Error(`Could not connect to WebSocket server at ${this.wsUrl}.`));
        }
      }, 8000);

      ws.onopen = () => {
        clearTimeout(timer);
        ws.send(JSON.stringify({
          type: 'join',
          room: this.roomCode,
          peerId: this.peerId,
          role: this.role,
          name: this.displayName,
        }));
        this._emit('connected', { transport: 'ws', peerId: this.peerId });
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          this._handleMessage(msg);
        } catch {
          // ignore malformed packet
        }
      };

      ws.onerror = () => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new Error(`WebSocket connection failed (${this.wsUrl}).`));
        } else {
          this._emit('error', { message: 'Signaling WebSocket error.' });
        }
      };

      ws.onclose = () => {
        if (!this._closed) {
          this._emit('disconnected', { reason: 'Signaling server connection closed.' });
        }
      };
    });
  }

  /* ---------- Transport 3: PeerJS Cloud (internet room codes, no server needed!) ---------- */
  async _connectPeerJS() {
    const Peer = await loadPeerJS();
    const hostId = roomHostPeerId(this.roomCode);

    return new Promise((resolve, reject) => {
      let settled = false;
      const baseOpts = {
        debug: 1,
        secure: location.protocol === 'https:',
        config: {
          iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
            { urls: 'stun:stun.cloudflare.com:3478' },
          ],
        },
      };
      const opts = this.peerJsConfig && this.peerJsConfig.host
        ? { ...baseOpts, ...this.peerJsConfig }
        : baseOpts;

      const desiredId = this.role === 'host' ? hostId : `${hostId}-${makePeerId()}`;
      const peer = new Peer(desiredId, opts);
      this._peer = peer;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { peer.destroy(); } catch {}
          reject(new Error('Timed out connecting to PeerJS signaling broker. Check internet or switch transport.'));
        }
      }, 15000);

      peer.on('open', (id) => {
        this.peerId = id;
        clearTimeout(timer);

        if (this.role === 'host') {
          this._emit('connected', { transport: 'peerjs', peerId: id });
          if (!settled) { settled = true; resolve(); }
        } else {
          // Viewer dials the host signaling data channel
          const conn = peer.connect(hostId, {
            reliable: true,
            serialization: 'json',
            metadata: { role: 'viewer', name: this.displayName, peerId: id },
          });
          this.hostPeerId = hostId;
          this._dataConns.set(hostId, conn);

          const dialTimer = setTimeout(() => {
            if (!settled) {
              settled = true;
              reject(new Error(`No active host found for room "${this.roomCode}". Make sure Host clicked "Start Hosting Room" using Internet Room mode.`));
            }
          }, 14000);

          conn.on('open', () => {
            clearTimeout(dialTimer);
            this._dataConns.set(hostId, conn);
            this._flushQueue(hostId);
            this._emit('connected', { transport: 'peerjs', peerId: id });
            this._emit('host-ready', { hostPeerId: hostId, name: 'Host' });
            conn.send({ kind: 'join', from: id, meta: { name: this.displayName } });
            if (!settled) { settled = true; resolve(); }
          });

          conn.on('data', (data) => {
            if (data && typeof data === 'object') this._handleMessage(data);
          });

          conn.on('close', () => {
            this._dataConns.delete(hostId);
            this._pendingQueues.delete(hostId);
            if (!this._closed) {
              this._emit('peer-left', { peerId: hostId, role: 'host' });
            }
          });

          conn.on('error', () => {
            clearTimeout(dialTimer);
            if (!settled) {
              settled = true;
              reject(new Error(`Could not reach room "${this.roomCode}".`));
            }
          });
        }
      });

      peer.on('connection', (conn) => {
        // Host receives viewer signaling channel — store immediately so replies never drop!
        if (this.role !== 'host') return;
        const remoteId = conn.peer;
        this._dataConns.set(remoteId, conn);

        conn.on('open', () => {
          this._dataConns.set(remoteId, conn);
          this._flushQueue(remoteId);
        });
        conn.on('data', (data) => {
          if (data && typeof data === 'object') {
            this._handleMessage({ ...data, from: remoteId });
          }
        });
        conn.on('close', () => {
          this._dataConns.delete(remoteId);
          this._pendingQueues.delete(remoteId);
          this._emit('peer-left', { peerId: remoteId, role: 'viewer' });
        });
      });

      peer.on('error', (err) => {
        clearTimeout(timer);
        if (err && err.type === 'unavailable-id') {
          const msg = `Room code "${this.roomCode}" is already active. Generate a new code or wait a moment.`;
          if (!settled) { settled = true; reject(new Error(msg)); }
          else this._emit('error', { message: msg });
          return;
        }
        if (err && err.type === 'peer-unavailable') {
          const msg = `No active host found for room "${this.roomCode}".`;
          if (!settled) { settled = true; reject(new Error(msg)); }
          else this._emit('error', { message: msg });
          return;
        }
        const msg = err?.message || 'PeerJS signaling error.';
        if (!settled) { settled = true; reject(new Error(msg)); }
        else this._emit('error', { message: msg });
      });

      peer.on('disconnected', () => {
        if (!this._closed && peer && !peer.destroyed) {
          this._emit('error', { message: 'Broker disconnected, attempting reconnect…' });
          try { peer.reconnect(); } catch {}
        }
      });
    });
  }

  /* ---------- Unified Message Handling ---------- */
  _handleMessage(msg) {
    const kind = msg.kind || msg.type;
    const from = msg.from || msg.peerId;
    if (kind === 'host-online') {
      if (this.role === 'viewer' && !this.hostPeerId) {
        this.hostPeerId = from;
        this.send(from, 'join', { meta: { name: this.displayName } });
      }
      return;
    }
    if (kind === 'join') {
      if (this.role === 'host') {
        this._emit('peer-joined', { peerId: from, meta: msg.meta || { name: msg.name || 'Viewer' } });
      }
      return;
    }
    if (kind === 'room-state') {
      if (msg.hostPeerId) this.hostPeerId = msg.hostPeerId;
      if (this.role === 'viewer' && msg.hostPeerId) {
        this._emit('host-ready', { hostPeerId: msg.hostPeerId, name: msg.hostName || 'Host' });
      }
      return;
    }
    if (kind === 'peer-joined') {
      this._emit('peer-joined', { peerId: msg.peerId, meta: msg.meta || { name: msg.name || 'Viewer' } });
      return;
    }
    if (kind === 'peer-left' || kind === 'leave') {
      this._emit('peer-left', { peerId: msg.peerId || from, role: msg.role });
      return;
    }
    if (kind === 'signal') {
      this._emit('signal', { from, data: msg.data });
      return;
    }
    if (kind === 'rejected') {
      this._emit('rejected', { reason: msg.reason || 'Host declined connection.' });
      return;
    }
    if (kind === 'kicked') {
      this._emit('kicked', { reason: msg.reason || 'Removed by host.' });
      return;
    }
    if (kind === 'error') {
      this._emit('error', { message: msg.message || 'Signaling error.' });
    }
  }

  _flushQueue(to) {
    const conn = this._dataConns.get(to);
    const q = this._pendingQueues.get(to);
    if (!conn || !conn.open || !q || q.length === 0) return;
    while (q.length > 0) {
      try { conn.send(q.shift()); } catch {}
    }
    this._pendingQueues.delete(to);
  }

  send(to, kind, payload = {}) {
    if (this._closed) return;
    // Always deep-clone to plain JSON so RTCSessionDescription/RTCIceCandidate never break cloning
    let safePayload = {};
    try { safePayload = JSON.parse(JSON.stringify(payload)); } catch { safePayload = payload; }

    if (this.transport === 'broadcast') {
      this._bcSend({ to, kind, ...safePayload });
    } else if (this.transport === 'ws' && this._ws && this._ws.readyState === WebSocket.OPEN) {
      this._ws.send(JSON.stringify({ type: kind, room: this.roomCode, to, from: this.peerId, ...safePayload }));
    } else if (this.transport === 'peerjs') {
      const msg = { kind, from: this.peerId, ...safePayload };
      const conn = this._dataConns.get(to);
      if (conn && conn.open) {
        try { conn.send(msg); } catch {}
      } else {
        if (!this._pendingQueues.has(to)) this._pendingQueues.set(to, []);
        this._pendingQueues.get(to).push(msg);
      }
    }
  }

  sendSignal(to, data) {
    this.send(to, 'signal', { data });
  }

  kick(peerId, reason = 'Removed by host.') {
    this.send(peerId, 'kicked', { reason });
    const conn = this._dataConns.get(peerId);
    if (conn) {
      setTimeout(() => { try { conn.close(); } catch {} }, 150);
    }
  }

  reject(peerId, reason = 'Wrong passcode or host denied entry.') {
    this.send(peerId, 'rejected', { reason });
  }

  close() {
    this._closed = true;
    if (this._heartbeat) clearInterval(this._heartbeat);
    if (this._bc) {
      try {
        this._bc.postMessage({ kind: 'leave', from: this.peerId, role: this.role });
        this._bc.close();
      } catch {}
      this._bc = null;
    }
    if (this._ws) {
      try { this._ws.close(); } catch {}
      this._ws = null;
    }
    this._dataConns.forEach((c) => { try { c.close(); } catch {} });
    this._dataConns.clear();
    if (this._peer) {
      try { this._peer.destroy(); } catch {}
      this._peer = null;
    }
  }
}
