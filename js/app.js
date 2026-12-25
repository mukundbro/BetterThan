/* VeilStream — Main Application State Machine, WebRTC Mesh & UI Controller */
import {
  VIDEO_PRESETS,
  AUDIO_PRESETS,
  DEFAULT_ICE_SERVERS,
  generateRoomCode,
  normalizeRoomCode,
  formatBytes,
  kbpsToMBPerHour,
  loadSavedSettings,
  saveSettings,
} from './config.js';
import { SignalingClient } from './signaling.js';
import {
  captureScreenWithAudio,
  AudioMixer,
  applyCodecPreferences,
  mungeOpusSdp,
  applyVideoSenderParams,
  PeerStatsTracker,
  VoiceActivityWatcher,
} from './media.js';
import { StealthPopupManager } from './popup.js';

/* ---------- DOM Helpers ---------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- Global App State ---------- */
const saved = loadSavedSettings();
const state = {
  view: 'landing', // 'landing' | 'host' | 'viewer'
  role: null,
  roomCode: generateRoomCode(),
  passcode: '',
  displayName: saved.displayName || '',
  settings: {
    transport: saved.transport || 'peerjs',
    wsUrl: saved.wsUrl || '',
    popupMode: saved.popupMode || 'auto',
    turnUrl: saved.turnUrl || '',
    turnUser: saved.turnUser || '',
    turnPass: saved.turnPass || '',
  },

  // Streaming settings
  presetId: 'text',
  customPreset: { ...VIDEO_PRESETS.text },
  codecPref: saved.codecPref || 'auto',
  audioPreset: saved.audioPreset || 'balanced',
  autoAbr: true,
  stealthHideMain: true,
  deafened: false,
  localPreviewPaused: false,

  // Host runtime
  signaling: null,
  screenStream: null,
  screenVideoTrack: null,
  screenAudioTrack: null,
  displaySurface: 'none',
  audioMixer: new AudioMixer(),
  hostMicEnabled: false,
  sysAudioMuted: false,
  autoDuck: true,
  vuTimer: null,
  peers: new Map(), // peerId -> { pc, dc, name, stream, camOn, micOn, speaking, approved, tracker, videoTx, audioTx }
  bitrateHistory: [],
  totalBytesSent: 0,
  voiceWatcher: null,

  // Viewer runtime
  viewerPc: null,
  viewerDc: null,
  viewerTracker: null,
  viewerPendingCandidates: [],
  viewerSelfStream: null,
  viewerCamOn: false,
  viewerMicOn: false,
  viewerZoom: 1,
  viewerMuted: false,
  hostPeerId: null,
  manualHostPeerId: 'manual-peer',
};

const popup = new StealthPopupManager({
  onStopShare: () => {
    if (state.role === 'host') stopScreenShare();
  },
  onToggleDeafen: (deafened) => {
    state.deafened = deafened;
    toast(deafened ? 'Viewer audio muted' : 'Viewer audio unmuted');
  },
  onToggleAutoDuck: (enabled) => {
    state.autoDuck = enabled;
    $('btnAutoDuckToggle')?.classList.toggle('muted', !enabled);
    if (!enabled) state.audioMixer.setDucked(false);
    toast(enabled ? 'Auto-Duck movie audio ON' : 'Auto-Duck movie audio OFF');
  },
  onSendChat: (text) => {
    appendChat('chatFeedHost', state.displayName, text, 'self');
    popup.showComment(state.displayName, text, true);
    broadcastData({ type: 'chat', from: state.displayName, text });
  },
  onOpenStateChange: (isOpen, mode) => {
    const btn = $('btnOpenStealthPopup');
    const lbl = $('popupBtnLabel');
    if (btn) btn.classList.toggle('open', isOpen);
    if (lbl) {
      lbl.textContent = isOpen
        ? (mode === 'doc-pip' ? 'Popup Active (Top)' : mode === 'native-pip' ? 'PiP Active' : 'Popup Open')
        : 'Open Stealth Popup';
    }
  },
});

/* ---------- Toast Notifications ---------- */
function toast(message, kind = 'ok', ms = 3200) {
  const stack = $('toastStack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, ms);
}

/* ---------- ICE Configuration ---------- */
function getIceServers() {
  const servers = [...DEFAULT_ICE_SERVERS];
  if (state.settings.turnUrl && state.settings.turnUrl.trim()) {
    const entry = { urls: state.settings.turnUrl.trim() };
    if (state.settings.turnUser) entry.username = state.settings.turnUser.trim();
    if (state.settings.turnPass) entry.credential = state.settings.turnPass;
    servers.push(entry);
  }
  return servers;
}

function activePreset() {
  return state.customPreset;
}

/* ---------- View Switching ---------- */
function showView(name) {
  state.view = name;
  $('viewLanding').hidden = name !== 'landing';
  $('viewHost').hidden = name !== 'host';
  $('viewViewer').hidden = name !== 'viewer';
  $('topbarRoomInfo').hidden = name === 'landing';
  $('roomCodeLabel').textContent = state.roomCode || '—';
  updateTransportChip();
  updateStealthGuardUI();
}

function updateTransportChip() {
  const dot = $('transportDot');
  const lbl = $('transportLabel');
  const t = state.settings.transport;
  dot.className = 't-dot';
  if (t === 'peerjs') lbl.textContent = 'Internet Room';
  else if (t === 'broadcast') { dot.classList.add('local'); lbl.textContent = 'Local Tabs Demo'; }
  else if (t === 'ws') { dot.classList.add('ws'); lbl.textContent = 'WebSocket Server'; }
  else if (t === 'manual') { dot.classList.add('manual'); lbl.textContent = 'Manual P2P'; }
}

function updateStealthGuardUI() {
  const pill = $('btnStealthInfo');
  const txt = $('guardStatusText');
  const banner = $('screenLeakBanner');

  if (state.role !== 'host') {
    pill.hidden = true;
    return;
  }
  pill.hidden = false;

  if (!state.screenVideoTrack) {
    pill.classList.remove('warn');
    txt.textContent = 'Stealth Ready';
    banner.hidden = true;
    popup.setGuardStatus('ok', 'Stealth Ready');
    return;
  }

  if (state.displaySurface === 'browser') {
    pill.classList.remove('warn');
    txt.textContent = 'Popup Hidden (Tab Safe)';
    banner.hidden = true;
    popup.setGuardStatus('ok', 'Hidden · Tab Safe');
  } else if (state.displaySurface === 'window') {
    pill.classList.remove('warn');
    txt.textContent = 'Popup Hidden (Window Safe)';
    banner.hidden = true;
    popup.setGuardStatus('ok', 'Hidden · Window Safe');
  } else if (state.displaySurface === 'monitor') {
    pill.classList.add('warn');
    txt.textContent = 'Entire Screen Shared!';
    banner.hidden = false;
    popup.setGuardStatus('warn', 'Screen Share Warning');
  } else {
    pill.classList.remove('warn');
    txt.textContent = 'Popup Active (Check Source)';
    banner.hidden = true;
    popup.setGuardStatus('ok', 'Popup Active');
  }
}

/* ---------- Modal Helpers ---------- */
function openModal(id) { $(id).hidden = false; }
function closeModal(id) { $(id).hidden = true; }

/* ---------- Chat & Reactions ---------- */
function appendChat(feedId, sender, text, kind = 'other') {
  const feed = $(feedId);
  if (!feed) return;
  const el = document.createElement('div');
  el.className = `chat-msg ${kind}`;
  if (kind === 'system') {
    el.textContent = text;
  } else {
    el.innerHTML = `<strong>${esc(sender)}</strong>${esc(text)}`;
  }
  feed.appendChild(el);
  feed.scrollTop = feed.scrollHeight;
}

function showFloatingEmoji(emoji) {
  const layer = $('reactionLayer');
  if (!layer) return;
  const el = document.createElement('span');
  el.className = 'float-emoji';
  el.textContent = emoji;
  el.style.left = `${15 + Math.random() * 70}%`;
  layer.appendChild(el);
  setTimeout(() => el.remove(), 2300);
}

/**
 * Displays ONLY the incoming comment text on the host screen (no bulky chat UI).
 */
function showHostCommentOverlay(text) {
  const layer = $('hostCommentLayer');
  if (!layer) return;
  const pill = document.createElement('div');
  pill.className = 'host-comment-pill';
  pill.textContent = String(text || '').trim();
  layer.appendChild(pill);
  while (layer.children.length > 3) layer.firstChild.remove();
  setTimeout(() => pill.classList.add('fading'), 5600);
  setTimeout(() => pill.remove(), 6100);
}

function syncAutoDuckState() {
  if (!state.autoDuck) {
    state.audioMixer.setDucked(false);
    return;
  }
  let anyoneSpeaking = false;
  for (const [, p] of state.peers) {
    if (p.speaking) { anyoneSpeaking = true; break; }
  }
  state.audioMixer.setDucked(anyoneSpeaking);
}

/* ---------- Quality Preset & Telemetry UI ---------- */
function selectPreset(presetId, syncSliders = true) {
  const base = VIDEO_PRESETS[presetId] || VIDEO_PRESETS.text;
  state.presetId = presetId;
  state.customPreset = { ...base };

  document.querySelectorAll('.preset-card').forEach((c) => {
    c.classList.toggle('active', c.dataset.preset === presetId);
  });

  if (syncSliders) {
    $('rngBitrate').value = base.maxBitrateKbps;
    $('rngFps').value = base.maxFramerate;
    $('selScale').value = String(base.scaleResolutionDownBy || 1);
    $('selContentHint').value = base.contentHint || 'detail';
  }
  updateEncoderLabels();
  applyLiveParamsToAllPeers();
}

function updateEncoderLabels() {
  const p = activePreset();
  $('lblBitrateVal').textContent = p.maxBitrateKbps >= 1000
    ? `${(p.maxBitrateKbps / 1000).toFixed(2)} Mbps`
    : `${p.maxBitrateKbps} kbps`;
  $('lblFpsVal').textContent = `${p.maxFramerate} fps`;
  const est = kbpsToMBPerHour(p.maxBitrateKbps + (AUDIO_PRESETS[state.audioPreset]?.bitrate || 64000) / 1000);
  $('estDataRate').textContent = est >= 1024 ? `~${(est / 1024).toFixed(1)} GB/hr` : `~${est} MB/hr`;
}

async function applyLiveParamsToAllPeers() {
  const p = activePreset();
  for (const [, peer] of state.peers) {
    if (peer.tracker) peer.tracker.resetAbr();
    if (peer.videoTx?.sender) {
      await applyVideoSenderParams(peer.videoTx.sender, p);
    }
  }
  if (state.screenVideoTrack) {
    try {
      state.screenVideoTrack.contentHint = p.contentHint || 'detail';
      await state.screenVideoTrack.applyConstraints({
        frameRate: { ideal: p.maxFramerate, max: Math.max(15, p.maxFramerate) },
      });
    } catch {}
  }
}

function drawSparkline() {
  const canvas = $('bitrateChart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);

  const pts = state.bitrateHistory;
  if (pts.length < 2) {
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.moveTo(0, H - 10);
    ctx.lineTo(W, H - 10);
    ctx.stroke();
    return;
  }

  const maxVal = Math.max(400, ...pts) * 1.15;
  const stepX = W / (Math.max(pts.length - 1, 1));

  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, 'rgba(34, 211, 238, 0.34)');
  grad.addColorStop(1, 'rgba(34, 211, 238, 0.01)');

  ctx.beginPath();
  pts.forEach((v, i) => {
    const x = i * stepX;
    const y = H - 6 - (v / maxVal) * (H - 14);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.lineTo((pts.length - 1) * stepX, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
}

function refreshHostAggregateStats() {
  let uploadKbps = 0;
  let fps = 0;
  let rtt = 0;
  let loss = 0;
  let width = 0;
  let height = 0;
  let codec = '—';
  let totalBytes = 0;
  let abrThrottled = false;
  let count = 0;

  for (const [, p] of state.peers) {
    const m = p.tracker?.lastMetrics;
    if (!m) continue;
    uploadKbps += m.totalKbps;
    fps = Math.max(fps, m.fps);
    rtt = Math.max(rtt, m.rttMs);
    loss = Math.max(loss, m.lossPct);
    width = Math.max(width, m.width);
    height = Math.max(height, m.height);
    if (m.codec && m.codec !== '—') codec = m.codec;
    totalBytes += m.totalBytes;
    if (m.abrFactor < 0.96) abrThrottled = true;
    count++;
  }

  state.totalBytesSent = totalBytes;
  state.bitrateHistory.push(uploadKbps);
  if (state.bitrateHistory.length > 42) state.bitrateHistory.shift();
  drawSparkline();

  $('statUpload').textContent = uploadKbps >= 1000 ? `${(uploadKbps / 1000).toFixed(2)} Mbps` : `${uploadKbps} kbps`;
  $('statFps').textContent = String(fps);
  $('statRtt').textContent = rtt ? `${rtt} ms` : '— ms';
  $('statLoss').textContent = `${loss.toFixed(1)}%`;

  $('hostOverlayRes').textContent = width && height ? `${width}×${height} @ ${fps}fps` : 'Negotiating…';
  $('hostOverlayCodec').textContent = codec;
  $('hostOverlayData').textContent = `${formatBytes(totalBytes)} sent`;

  const abrChip = $('abrStatusChip');
  if (!state.autoAbr) {
    abrChip.textContent = 'ABR Off';
    abrChip.classList.remove('throttled');
  } else if (abrThrottled) {
    abrChip.textContent = 'ABR Saving Data';
    abrChip.classList.add('throttled');
  } else {
    abrChip.textContent = count > 0 ? 'ABR Optimal' : 'ABR Ready';
    abrChip.classList.remove('throttled');
  }

  popup.setStatsText(`${uploadKbps} kbps · ${fps}fps · ${formatBytes(totalBytes)}`);
}

/* ---------- Host: Start / Manage Hosting Room ---------- */
async function startHosting() {
  state.role = 'host';
  state.displayName = ($('hostNameInput').value.trim() || 'Host').slice(0, 24);
  state.roomCode = normalizeRoomCode($('hostRoomInput').value) || generateRoomCode();
  state.passcode = $('hostPassInput').value.trim();
  const chosenPreset = $('hostPresetSelect').value || 'text';

  state.settings.displayName = state.displayName;
  saveSettings({ ...state.settings, displayName: state.displayName, codecPref: state.codecPref, audioPreset: state.audioPreset });

  showView('host');
  selectPreset(chosenPreset);
  $('btnManualHandshakeHost').hidden = state.settings.transport !== 'manual';

  if (!state.voiceWatcher) {
    state.voiceWatcher = new VoiceActivityWatcher((peerId, speaking) => {
      const peer = state.peers.get(peerId);
      if (peer) peer.speaking = speaking;
      popup.setSpeaking(peerId, speaking);
      const row = document.querySelector(`[data-viewer-row="${peerId}"]`);
      if (row) row.classList.toggle('speaking', speaking);
      syncAutoDuckState();
    });
  }

  // Start VU meter animation loop
  if (!state.vuTimer) {
    state.vuTimer = setInterval(() => {
      const lv = state.audioMixer.getLevels();
      $('vuSystem').style.width = `${Math.round(lv.system * 100)}%`;
      $('vuMic').style.width = `${Math.round(lv.mic * 100)}%`;
    }, 90);
  }

  try {
    state.signaling = new SignalingClient({
      transport: state.settings.transport,
      roomCode: state.roomCode,
      role: 'host',
      displayName: state.displayName,
      wsUrl: state.settings.wsUrl,
      onEvent: (type, payload) => onHostSignalingEvent(type, payload),
    });
    await state.signaling.connect();
    toast(`Room ${state.roomCode} ready! Share the code or invite link.`, 'ok', 4200);
    appendChat('chatFeedHost', '', `Room ${state.roomCode} created (${state.settings.transport}).`, 'system');
  } catch (err) {
    toast(err.message || 'Failed to start signaling.', 'err', 5500);
    appendChat('chatFeedHost', '', `Signaling error: ${err.message}`, 'system');
  }
}

function onHostSignalingEvent(type, payload) {
  if (type === 'peer-joined') {
    const { peerId, meta } = payload;
    createHostPeerConnection(peerId, meta?.name || 'Viewer');
  } else if (type === 'signal') {
    handleHostSignal(payload.from, payload.data);
  } else if (type === 'peer-left') {
    removeHostPeer(payload.peerId);
  } else if (type === 'error') {
    toast(payload.message, 'warn', 4500);
  }
}

function createHostPeerConnection(peerId, name = 'Viewer') {
  if (state.peers.has(peerId)) removeHostPeer(peerId);

  const pc = new RTCPeerConnection({ iceServers: getIceServers() });
  const dc = pc.createDataChannel('veil-data', { ordered: true });

  // Pre-create transceivers so codec preference & instant replaceTrack work cleanly
  const videoTx = pc.addTransceiver('video', { direction: 'sendrecv' });
  const audioTx = pc.addTransceiver('audio', { direction: 'sendrecv' });
  applyCodecPreferences(videoTx, state.codecPref);

  const approved = !state.passcode; // require DataChannel auth handshake if passcode is set
  const peer = {
    pc,
    dc,
    name,
    stream: new MediaStream(),
    camOn: false,
    micOn: false,
    speaking: false,
    approved,
    videoTx,
    audioTx,
    pendingCandidates: [],
    tracker: null,
  };
  state.peers.set(peerId, peer);

  if (approved) attachHostMediaToPeer(peer);

  pc.onicecandidate = (ev) => {
    if (ev.candidate && state.signaling && state.settings.transport !== 'manual') {
      const c = {
        candidate: ev.candidate.candidate,
        sdpMid: ev.candidate.sdpMid,
        sdpMLineIndex: ev.candidate.sdpMLineIndex,
      };
      state.signaling.sendSignal(peerId, { type: 'candidate', candidate: c });
    }
  };

  pc.ontrack = (ev) => {
    const track = ev.track;
    peer.stream.addTrack(track);
    if (track.kind === 'video') {
      peer.camOn = !track.muted && track.enabled;
      track.onmute = () => { peer.camOn = false; syncViewerUIs(); };
      track.onunmute = () => { peer.camOn = true; syncViewerUIs(); };
    }
    if (track.kind === 'audio') {
      state.voiceWatcher?.attach(peerId, peer.stream);
    }
    syncViewerUIs();
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') {
      toast(`${peer.name} connected`, 'ok');
    } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      removeHostPeer(peerId);
    }
  };

  dc.onopen = () => {
    if (approved) {
      dc.send(JSON.stringify({ type: 'auth-ok', hostName: state.displayName }));
    }
    dc.send(JSON.stringify({ type: 'meta', hostName: state.displayName, hasScreen: Boolean(state.screenVideoTrack) }));
  };

  dc.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    handleHostDataMessage(peerId, msg);
  };

  peer.tracker = new PeerStatsTracker(pc, {
    role: 'host',
    peerId,
    getTargetPreset: () => activePreset(),
    isAbrEnabled: () => state.autoAbr,
    onStats: () => refreshHostAggregateStats(),
    onAbrAdjust: async (override) => {
      if (peer.videoTx?.sender && peer.approved) {
        await applyVideoSenderParams(peer.videoTx.sender, activePreset(), override);
      }
    },
  });
  peer.tracker.start(1500);

  syncViewerUIs();

  // Initiate offer for non-manual transports
  if (state.settings.transport !== 'manual') {
    (async () => {
      try {
        const offer = await pc.createOffer();
        offer.sdp = mungeOpusSdp(offer.sdp, state.audioPreset);
        await pc.setLocalDescription(offer);
        state.signaling.sendSignal(peerId, {
          type: 'offer',
          sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
        });
      } catch (err) {
        console.warn('Offer error:', err);
      }
    })();
  }
  return peer;
}

async function attachHostMediaToPeer(peer) {
  if (!peer) return;
  if (state.screenVideoTrack) {
    try {
      await peer.videoTx.sender.replaceTrack(state.screenVideoTrack);
      await applyVideoSenderParams(peer.videoTx.sender, activePreset());
    } catch {}
  }
  const mixedAudio = getActiveHostAudioTrack();
  if (mixedAudio) {
    try { await peer.audioTx.sender.replaceTrack(mixedAudio); } catch {}
  }
}

function getActiveHostAudioTrack() {
  if (!state.screenAudioTrack && !state.hostMicEnabled) return null;
  return state.audioMixer.getMixedTrack();
}

async function handleHostSignal(from, data) {
  const peer = state.peers.get(from);
  if (!peer || !data) return;
  try {
    if (data.type === 'answer' && data.sdp) {
      await peer.pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      // Flush any ICE candidates that arrived before the answer
      while (peer.pendingCandidates.length > 0) {
        const cand = peer.pendingCandidates.shift();
        await peer.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }
    } else if (data.type === 'candidate' && data.candidate) {
      if (peer.pc.remoteDescription && peer.pc.remoteDescription.type) {
        await peer.pc.addIceCandidate(new RTCIceCandidate(data.candidate));
      } else {
        peer.pendingCandidates.push(data.candidate);
      }
    }
  } catch (err) {
    console.warn('Host signal error:', err);
  }
}

function handleHostDataMessage(peerId, msg) {
  const peer = state.peers.get(peerId);
  if (!peer || !msg) return;

  if (msg.type === 'auth') {
    if (!state.passcode || msg.pass === state.passcode) {
      peer.approved = true;
      peer.name = (msg.name || peer.name || 'Viewer').slice(0, 24);
      peer.dc.send(JSON.stringify({ type: 'auth-ok', hostName: state.displayName }));
      attachHostMediaToPeer(peer);
      syncViewerUIs();
    } else {
      peer.dc.send(JSON.stringify({ type: 'auth-fail', reason: 'Incorrect room passcode.' }));
      state.signaling?.reject(peerId, 'Incorrect room passcode.');
      setTimeout(() => removeHostPeer(peerId), 200);
    }
    return;
  }

  if (!peer.approved) return;

  if (msg.type === 'media-state') {
    peer.camOn = Boolean(msg.camOn);
    peer.micOn = Boolean(msg.micOn);
    syncViewerUIs();
  } else if (msg.type === 'chat' && msg.text) {
    appendChat('chatFeedHost', peer.name, msg.text, 'other');
    popup.showComment(peer.name, msg.text, false);
    showHostCommentOverlay(msg.text);
    bumpChatUnread('host');
    broadcastData({ type: 'chat', from: peer.name, text: msg.text }, peerId);
  } else if (msg.type === 'reaction' && msg.emoji) {
    popup.showToast(`${peer.name} reacted ${msg.emoji}`);
    broadcastData({ type: 'reaction', emoji: msg.emoji, from: peer.name });
  } else if (msg.type === 'low-data-req') {
    toast(`${peer.name} requested lower data usage`, 'warn', 4500);
    popup.showToast(`${peer.name} asked for Lower Data`);
  }
}

function broadcastData(obj, exceptPeerId = null) {
  const payload = JSON.stringify(obj);
  for (const [id, p] of state.peers) {
    if (id === exceptPeerId || !p.approved) continue;
    if (p.dc && p.dc.readyState === 'open') {
      try { p.dc.send(payload); } catch {}
    }
  }
}

function removeHostPeer(peerId) {
  const peer = state.peers.get(peerId);
  if (!peer) return;
  peer.tracker?.stop();
  state.voiceWatcher?.detach(peerId);
  try { peer.dc?.close(); } catch {}
  try { peer.pc?.close(); } catch {}
  state.peers.delete(peerId);
  toast(`${peer.name} left`, 'warn');
  syncViewerUIs();
  refreshHostAggregateStats();
}

function syncViewerUIs() {
  const approvedList = Array.from(state.peers.entries())
    .filter(([, p]) => p.approved)
    .map(([peerId, p]) => ({
      peerId,
      name: p.name,
      stream: p.stream,
      camOn: p.camOn,
      micOn: p.micOn,
      speaking: p.speaking,
    }));

  $('viewerCountBadge').textContent = String(approvedList.length);
  popup.setViewers(approvedList);

  const listEl = $('hostViewerList');
  if (approvedList.length === 0) {
    listEl.innerHTML = `<div class="empty-inline">No viewers yet. Copy your room code or invite link above to let friends join.</div>`;
    return;
  }

  listEl.innerHTML = '';
  for (const v of approvedList) {
    const row = document.createElement('div');
    row.className = `viewer-row${v.speaking ? ' speaking' : ''}`;
    row.dataset.viewerRow = v.peerId;
    const initials = v.name.slice(0, 2).toUpperCase();
    const status = [
      v.camOn ? 'Cam On' : 'Cam Off',
      v.micOn ? 'Mic On' : 'Mic Off',
    ].join(' · ');

    row.innerHTML = `
      <div class="vr-meta">
        <div class="vr-thumb">${state.stealthHideMain || !v.camOn ? esc(initials) : '<video autoplay muted playsinline></video>'}</div>
        <div class="vr-text">
          <strong>${esc(v.name)}</strong>
          <small>${state.stealthHideMain ? `${status} (in Popup)` : status}</small>
        </div>
      </div>
      <div class="vr-actions">
        <button class="btn-danger btn-sm" data-kick="${esc(v.peerId)}">Kick</button>
      </div>
    `;

    if (!state.stealthHideMain && v.camOn) {
      const vid = row.querySelector('video');
      if (vid) vid.srcObject = v.stream;
    }

    row.querySelector('[data-kick]')?.addEventListener('click', () => {
      state.signaling?.kick(v.peerId, 'Removed by host.');
      removeHostPeer(v.peerId);
    });
    listEl.appendChild(row);
  }
}

/* ---------- Host: Capture & Replace Screen Share ---------- */
async function startOrSwitchScreenShare() {
  try {
    const cap = await captureScreenWithAudio(activePreset(), { includeAudio: true });

    // Clean up old screen tracks after new capture succeeds
    if (state.screenStream) {
      state.screenStream.getTracks().forEach((t) => t.stop());
    }

    state.screenStream = cap.stream;
    state.screenVideoTrack = cap.videoTrack;
    state.screenAudioTrack = cap.systemAudioTrack;
    state.displaySurface = cap.displaySurface;

    state.audioMixer.attachSystemTrack(cap.systemAudioTrack);
    $('btnSysAudioMute').classList.toggle('muted', !cap.hasAudio || state.sysAudioMuted);
    $('noAudioBanner').hidden = cap.hasAudio;

    const preview = $('hostPreviewVideo');
    if (!state.localPreviewPaused) {
      preview.srcObject = new MediaStream([cap.videoTrack]);
      preview.play().catch(() => {});
    }
    $('hostStageEmpty').hidden = true;
    $('hostOverlayTop').hidden = false;
    $('btnToggleLocalPreview').hidden = false;
    $('btnHostShareToggle').textContent = 'Switch Source';
    $('liveStatusBadge').classList.add('live');
    $('liveStatusText').textContent = 'LIVE';

    cap.videoTrack.onended = () => stopScreenShare();

    // Push live tracks into every connected peer
    const mixedAudio = getActiveHostAudioTrack();
    for (const [, p] of state.peers) {
      if (!p.approved) continue;
      try {
        await p.videoTx.sender.replaceTrack(cap.videoTrack);
        await applyVideoSenderParams(p.videoTx.sender, activePreset());
        if (mixedAudio) await p.audioTx.sender.replaceTrack(mixedAudio);
      } catch {}
    }

    broadcastData({ type: 'meta', hostName: state.displayName, hasScreen: true });
    updateStealthGuardUI();

    if (cap.displaySurface === 'monitor') {
      toast('Entire Screen shared — drag Stealth Popup to a 2nd monitor or switch to Tab/Window!', 'warn', 6000);
    } else if (!cap.hasAudio) {
      toast('Sharing video (no system audio ticked). Re-share to include audio.', 'warn', 4500);
    } else {
      toast(`Live! Stealth popup is hidden (${cap.displaySurface === 'browser' ? 'Tab' : 'Window'} share).`, 'ok', 4200);
    }
  } catch (err) {
    if (err && err.name === 'NotAllowedError') {
      toast('Screen share cancelled.', 'warn');
    } else {
      toast(err.message || 'Could not start screen share.', 'err', 5000);
    }
  }
}

async function stopScreenShare() {
  if (state.screenStream) {
    state.screenStream.getTracks().forEach((t) => t.stop());
    state.screenStream = null;
  }
  state.screenVideoTrack = null;
  state.screenAudioTrack = null;
  state.displaySurface = 'none';
  state.audioMixer.attachSystemTrack(null);

  $('hostPreviewVideo').srcObject = null;
  $('hostStageEmpty').hidden = false;
  $('hostOverlayTop').hidden = true;
  $('btnToggleLocalPreview').hidden = true;
  $('noAudioBanner').hidden = true;
  $('btnHostShareToggle').textContent = 'Share Screen';
  $('btnSysAudioMute').classList.add('muted');
  $('liveStatusBadge').classList.remove('live');
  $('liveStatusText').textContent = 'READY';

  for (const [, p] of state.peers) {
    try { await p.videoTx.sender.replaceTrack(null); } catch {}
    if (!state.hostMicEnabled) {
      try { await p.audioTx.sender.replaceTrack(null); } catch {}
    }
  }
  broadcastData({ type: 'meta', hostName: state.displayName, hasScreen: false });
  updateStealthGuardUI();
}

async function toggleHostMic() {
  try {
    if (!state.hostMicEnabled) {
      await state.audioMixer.enableMic();
      state.hostMicEnabled = true;
      $('btnHostMicToggle').classList.remove('muted');
      const mixed = state.audioMixer.getMixedTrack();
      for (const [, p] of state.peers) {
        if (p.approved && mixed) {
          try { await p.audioTx.sender.replaceTrack(mixed); } catch {}
        }
      }
      toast('Host microphone mixed into stream');
    } else {
      state.audioMixer.disableMic();
      state.hostMicEnabled = false;
      $('btnHostMicToggle').classList.add('muted');
      toast('Host microphone muted');
    }
  } catch {
    toast('Microphone permission denied.', 'err');
  }
}

/* ---------- Viewer: Join & Watch ---------- */
async function joinRoom() {
  state.role = 'viewer';
  state.displayName = ($('viewerNameInput').value.trim() || 'Viewer').slice(0, 24);
  state.roomCode = normalizeRoomCode($('viewerRoomInput').value);
  state.passcode = $('viewerPassInput').value.trim();

  if (!state.roomCode && state.settings.transport !== 'manual') {
    toast('Please enter a room code to join.', 'warn');
    return;
  }

  const joinMode = document.querySelector('input[name="joinMedia"]:checked')?.value || 'watch';
  showView('viewer');
  $('viewerWaitingOverlay').hidden = false;
  $('viewerWaitingTitle').textContent = 'Connecting to host…';
  $('viewerWaitingSub').textContent = `Joining room ${state.roomCode || '(manual)'} via ${state.settings.transport}…`;
  $('btnManualHandshakeViewer').hidden = state.settings.transport !== 'manual';

  if (joinMode === 'mic' || joinMode === 'cam') {
    await enableViewerMedia({ video: joinMode === 'cam', audio: true });
  }

  if (state.settings.transport === 'manual') {
    openManualHandshake('viewer');
    return;
  }

  try {
    state.signaling = new SignalingClient({
      transport: state.settings.transport,
      roomCode: state.roomCode,
      role: 'viewer',
      displayName: state.displayName,
      wsUrl: state.settings.wsUrl,
      onEvent: (type, payload) => onViewerSignalingEvent(type, payload),
    });
    await state.signaling.connect();
    appendChat('chatFeedViewer', '', `Joined signaling for ${state.roomCode}. Waiting for host…`, 'system');
  } catch (err) {
    $('viewerWaitingTitle').textContent = 'Could not join room';
    $('viewerWaitingSub').textContent = err.message;
    toast(err.message, 'err', 5500);
  }
}

async function onViewerSignalingEvent(type, payload) {
  if (type === 'host-ready') {
    $('viewerWaitingTitle').textContent = 'Host found!';
    $('viewerWaitingSub').textContent = 'Exchanging encrypted WebRTC handshake…';
  } else if (type === 'signal') {
    state.hostPeerId = payload.from;
    await handleViewerSignal(payload.from, payload.data);
  } else if (type === 'peer-left') {
    if (!state.hostPeerId || payload.peerId === state.hostPeerId) {
      $('viewerWaitingOverlay').hidden = false;
      $('viewerWaitingTitle').textContent = 'Host ended the stream';
      $('viewerWaitingSub').textContent = 'You can wait for them to restart or return home.';
      $('viewerRemoteVideo').srcObject = null;
      toast('Host disconnected', 'warn');
    }
  } else if (type === 'rejected' || type === 'kicked') {
    toast(payload.reason || 'Disconnected by host.', 'err', 5500);
    leaveSession();
  } else if (type === 'error') {
    toast(payload.message, 'warn', 4500);
  }
}

function ensureViewerPeerConnection() {
  if (state.viewerPc) return state.viewerPc;
  const pc = new RTCPeerConnection({ iceServers: getIceServers() });
  state.viewerPc = pc;

  pc.onicecandidate = (ev) => {
    if (ev.candidate && state.signaling && state.hostPeerId && state.settings.transport !== 'manual') {
      const c = {
        candidate: ev.candidate.candidate,
        sdpMid: ev.candidate.sdpMid,
        sdpMLineIndex: ev.candidate.sdpMLineIndex,
      };
      state.signaling.sendSignal(state.hostPeerId, { type: 'candidate', candidate: c });
    }
  };

  pc.oniceconnectionstatechange = () => {
    const s = pc.iceConnectionState;
    if (s === 'checking') {
      $('viewerWaitingTitle').textContent = 'Negotiating connection…';
      $('viewerWaitingSub').textContent = 'Setting up direct peer-to-peer stream…';
    } else if (s === 'failed') {
      $('viewerWaitingTitle').textContent = 'Direct connection blocked by network';
      $('viewerWaitingSub').textContent = 'Different Wi-Fi/mobile NATs can block direct P2P. Try same Wi-Fi, or add a free TURN server in Settings (gear icon).';
      toast('WebRTC ICE failed — TURN server may be needed across mobile/Wi-Fi', 'err', 6500);
    }
  };

  const remoteStream = new MediaStream();
  pc.ontrack = (ev) => {
    remoteStream.addTrack(ev.track);
    const v = $('viewerRemoteVideo');
    if (v.srcObject !== remoteStream) v.srcObject = remoteStream;
    v.play().catch(() => {});
    if (ev.track.kind === 'video') {
      ev.track.onunmute = () => {
        $('viewerWaitingOverlay').hidden = true;
        $('liveStatusBadge').classList.add('live');
        $('liveStatusText').textContent = 'WATCHING';
      };
      if (!ev.track.muted) {
        $('viewerWaitingOverlay').hidden = true;
        $('liveStatusBadge').classList.add('live');
        $('liveStatusText').textContent = 'WATCHING';
      }
    }
  };

  pc.ondatachannel = (ev) => {
    const dc = ev.channel;
    state.viewerDc = dc;
    dc.onopen = () => {
      dc.send(JSON.stringify({ type: 'auth', pass: state.passcode, name: state.displayName }));
      sendViewerMediaState();
    };
    dc.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === 'auth-fail') {
        toast(msg.reason || 'Wrong passcode.', 'err', 5000);
        leaveSession();
      } else if (msg.type === 'meta') {
        if (!msg.hasScreen) {
          $('viewerWaitingOverlay').hidden = false;
          $('viewerWaitingTitle').textContent = `Connected to ${msg.hostName || 'Host'}`;
          $('viewerWaitingSub').textContent = 'Waiting for host to start sharing their screen…';
        }
      } else if (msg.type === 'chat' && msg.text) {
        appendChat('chatFeedViewer', msg.from || 'Host', msg.text, 'other');
      } else if (msg.type === 'reaction' && msg.emoji) {
        showFloatingEmoji(msg.emoji);
      }
    };
  };

  state.viewerTracker = new PeerStatsTracker(pc, {
    role: 'viewer',
    peerId: 'host',
    onStats: (m) => {
      $('vStatRes').textContent = m.width && m.height ? `${m.width}×${m.height}` : '—';
      $('vStatBitrate').textContent = m.totalKbps >= 1000 ? `${(m.totalKbps / 1000).toFixed(2)} Mbps` : `${m.totalKbps} kbps`;
      $('vStatFps').textContent = String(m.fps);
      $('vStatCodec').textContent = m.codec;
      $('vStatNet').textContent = `${m.rttMs || '—'} ms · ${m.lossPct}%`;
      $('vStatBytes').textContent = formatBytes(m.totalBytes);
    },
  });
  state.viewerTracker.start(1500);

  return pc;
}

async function attachViewerSelfTracks() {
  const pc = state.viewerPc;
  if (!pc || !state.viewerSelfStream) return;
  const vTrack = state.viewerSelfStream.getVideoTracks()[0] || null;
  const aTrack = state.viewerSelfStream.getAudioTracks()[0] || null;
  for (const tx of pc.getTransceivers()) {
    if (tx.receiver.track?.kind === 'video' && vTrack) {
      await tx.sender.replaceTrack(vTrack).catch(() => {});
    }
    if (tx.receiver.track?.kind === 'audio' && aTrack) {
      await tx.sender.replaceTrack(aTrack).catch(() => {});
    }
  }
}

async function handleViewerSignal(from, data) {
  const pc = ensureViewerPeerConnection();
  try {
    if (data.type === 'offer' && data.sdp) {
      $('viewerWaitingTitle').textContent = 'Handshake received…';
      $('viewerWaitingSub').textContent = 'Opening low-data video & audio tunnel…';
      await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      // Flush queued ICE candidates that arrived before the offer
      while (state.viewerPendingCandidates.length > 0) {
        const cand = state.viewerPendingCandidates.shift();
        await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
      }
      await attachViewerSelfTracks();
      const answer = await pc.createAnswer();
      answer.sdp = mungeOpusSdp(answer.sdp, 'balanced');
      await pc.setLocalDescription(answer);
      state.signaling.sendSignal(from, {
        type: 'answer',
        sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
      });
    } else if (data.type === 'candidate' && data.candidate) {
      if (pc.remoteDescription && pc.remoteDescription.type) {
        await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
      } else {
        state.viewerPendingCandidates.push(data.candidate);
      }
    }
  } catch (err) {
    console.warn('Viewer signal error:', err);
  }
}

async function enableViewerMedia({ video = false, audio = false }) {
  try {
    if (!state.viewerSelfStream) {
      state.viewerSelfStream = new MediaStream();
    }
    if (video && state.viewerSelfStream.getVideoTracks().length === 0) {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 320, max: 480 }, height: { ideal: 240, max: 360 }, frameRate: { ideal: 15, max: 24 } },
      });
      state.viewerSelfStream.addTrack(s.getVideoTracks()[0]);
      state.viewerCamOn = true;
    }
    if (audio && state.viewerSelfStream.getAudioTracks().length === 0) {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      state.viewerSelfStream.addTrack(s.getAudioTracks()[0]);
      state.viewerMicOn = true;
    }
    const selfVid = $('viewerSelfVideo');
    selfVid.srcObject = state.viewerCamOn ? new MediaStream(state.viewerSelfStream.getVideoTracks()) : null;
    $('viewerSelfPlaceholder').hidden = state.viewerCamOn;
    $('btnViewerToggleCam').textContent = state.viewerCamOn ? 'Cam On' : 'Cam Off';
    $('btnViewerToggleMic').textContent = state.viewerMicOn ? 'Mic On' : 'Mic Off';
    await attachViewerSelfTracks();
    sendViewerMediaState();
  } catch {
    toast('Camera/mic access denied — continuing in Watch Only mode.', 'warn');
  }
}

function sendViewerMediaState() {
  if (state.viewerDc?.readyState === 'open') {
    state.viewerDc.send(JSON.stringify({
      type: 'media-state',
      camOn: state.viewerCamOn,
      micOn: state.viewerMicOn,
    }));
  }
}

/* ---------- Manual Copy/Paste SDP Handshake ---------- */
function waitIceComplete(pc, timeoutMs = 2800) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const timer = setTimeout(resolve, timeoutMs);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

function openManualHandshake(role) {
  $('manualHostPanel').hidden = role !== 'host';
  $('manualViewerPanel').hidden = role !== 'viewer';
  openModal('modalManual');
}

/* ---------- Leave / Cleanup ---------- */
function leaveSession() {
  popup.close();
  if (state.vuTimer) { clearInterval(state.vuTimer); state.vuTimer = null; }
  stopScreenShare();
  state.audioMixer.disableMic();
  state.voiceWatcher?.destroy();
  state.voiceWatcher = null;

  for (const [id] of state.peers) removeHostPeer(id);
  state.peers.clear();

  state.viewerTracker?.stop();
  state.viewerTracker = null;
  try { state.viewerDc?.close(); } catch {}
  try { state.viewerPc?.close(); } catch {}
  state.viewerDc = null;
  state.viewerPc = null;
  state.viewerPendingCandidates = [];

  if (state.viewerSelfStream) {
    state.viewerSelfStream.getTracks().forEach((t) => t.stop());
    state.viewerSelfStream = null;
  }
  state.viewerCamOn = false;
  state.viewerMicOn = false;
  $('viewerRemoteVideo').srcObject = null;
  $('viewerSelfVideo').srcObject = null;

  state.signaling?.close();
  state.signaling = null;
  state.role = null;
  state.bitrateHistory = [];
  $('liveStatusBadge').classList.remove('live');
  $('liveStatusText').textContent = 'READY';
  showView('landing');
}

/* ---------- Chat Unread Counter ---------- */
let unreadHost = 0;
function bumpChatUnread(who) {
  if (who !== 'host') return;
  const activeTab = document.querySelector('.dock-tab.active')?.dataset.tab;
  if (activeTab === 'chat') return;
  unreadHost++;
  const badge = $('chatUnreadHost');
  badge.textContent = String(unreadHost);
  badge.hidden = false;
}

/* ---------- Wire Up Events ---------- */
function bindEvents() {
  // Landing defaults & URL room param
  $('hostNameInput').value = state.displayName;
  $('viewerNameInput').value = state.displayName;
  $('hostRoomInput').value = state.roomCode;

  const urlRoom = new URLSearchParams(location.search).get('room');
  if (urlRoom) {
    $('viewerRoomInput').value = normalizeRoomCode(urlRoom);
    toast(`Room ${normalizeRoomCode(urlRoom)} loaded — enter your name and click Join!`);
  }

  $('btnGenRoom').addEventListener('click', () => {
    state.roomCode = generateRoomCode();
    $('hostRoomInput').value = state.roomCode;
  });

  $('btnStartHost').addEventListener('click', startHosting);
  $('btnJoinRoom').addEventListener('click', joinRoom);
  $('btnHomeBrand').addEventListener('click', () => {
    if (state.role && !confirm('Leave the active room and return home?')) return;
    leaveSession();
  });

  // Topbar copy buttons
  $('btnCopyRoom').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(state.roomCode); toast(`Copied code ${state.roomCode}`); } catch {}
  });
  $('btnCopyLink').addEventListener('click', async () => {
    const u = new URL(location.href);
    u.searchParams.set('room', state.roomCode);
    try { await navigator.clipboard.writeText(u.toString()); toast('Invite link copied!'); } catch {}
  });

  // Modals
  $('btnOpenStealthGuide').addEventListener('click', () => openModal('modalStealthGuide'));
  $('btnStealthInfo').addEventListener('click', () => openModal('modalStealthGuide'));
  $('btnOpenSettings').addEventListener('click', () => syncSettingsModal());
  $('btnOpenTransportChip').addEventListener('click', () => syncSettingsModal());

  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  document.querySelectorAll('.modal-backdrop').forEach((bd) => {
    bd.addEventListener('click', (e) => {
      if (e.target === bd) bd.hidden = true;
    });
  });

  $('setTransport').addEventListener('change', () => updateTransportHintUI());
  $('btnSaveSettings').addEventListener('click', () => {
    state.settings.transport = $('setTransport').value;
    state.settings.wsUrl = $('setWsUrl').value.trim();
    state.settings.popupMode = $('setPopupMode').value;
    state.settings.turnUrl = $('setTurnUrl').value.trim();
    state.settings.turnUser = $('setTurnUser').value.trim();
    state.settings.turnPass = $('setTurnPass').value;
    saveSettings({ ...state.settings, displayName: state.displayName, codecPref: state.codecPref, audioPreset: state.audioPreset });
    updateTransportChip();
    closeModal('modalSettings');
    toast('Settings saved');
  });

  // Host controls
  $('btnStartShareBig').addEventListener('click', startOrSwitchScreenShare);
  $('btnHostShareToggle').addEventListener('click', startOrSwitchScreenShare);
  $('btnBannerSwitchSource').addEventListener('click', startOrSwitchScreenShare);
  $('btnBannerReshareAudio').addEventListener('click', startOrSwitchScreenShare);

  const openPopup = async () => {
    try {
      const mode = await popup.open({ preferred: state.settings.popupMode });
      toast(
        mode === 'doc-pip'
          ? 'Always-On-Top Stealth Popup opened!'
          : mode === 'window'
            ? 'Detached Stealth Popup Window opened!'
            : 'Native PiP Stealth Popup opened!'
      );
    } catch (err) {
      toast(err.message, 'err', 5000);
    }
  };
  $('btnOpenStealthPopup').addEventListener('click', openPopup);
  $('btnOpenPopupEmpty').addEventListener('click', openPopup);

  $('btnToggleLocalPreview').addEventListener('click', () => {
    state.localPreviewPaused = !state.localPreviewPaused;
    const vid = $('hostPreviewVideo');
    if (state.localPreviewPaused) {
      vid.srcObject = null;
      $('btnToggleLocalPreview').textContent = 'Show Preview';
    } else if (state.screenVideoTrack) {
      vid.srcObject = new MediaStream([state.screenVideoTrack]);
      vid.play().catch(() => {});
      $('btnToggleLocalPreview').textContent = 'Hide Preview';
    }
  });

  $('btnSysAudioMute').addEventListener('click', () => {
    state.sysAudioMuted = !state.sysAudioMuted;
    state.audioMixer.setSystemMuted(state.sysAudioMuted);
    $('btnSysAudioMute').classList.toggle('muted', state.sysAudioMuted || !state.screenAudioTrack);
  });
  $('btnAutoDuckToggle').addEventListener('click', () => {
    state.autoDuck = !state.autoDuck;
    $('btnAutoDuckToggle').classList.toggle('muted', !state.autoDuck);
    popup.setAutoDuck(state.autoDuck);
    syncAutoDuckState();
    toast(state.autoDuck ? 'Auto-Duck movie audio ON' : 'Auto-Duck movie audio OFF');
  });
  $('btnHostMicToggle').addEventListener('click', toggleHostMic);
  $('btnLeaveHost').addEventListener('click', leaveSession);
  $('btnManualHandshakeHost').addEventListener('click', () => openManualHandshake('host'));
  $('btnManualHandshakeViewer').addEventListener('click', () => openManualHandshake('viewer'));

  // Dock tabs
  document.querySelectorAll('.dock-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.dock-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.tab;
      $('paneQuality').classList.toggle('active', target === 'quality');
      $('paneViewers').classList.toggle('active', target === 'viewers');
      $('paneChatHost').classList.toggle('active', target === 'chat');
      if (target === 'chat') {
        unreadHost = 0;
        $('chatUnreadHost').hidden = true;
      }
    });
  });

  // Quality presets & sliders
  document.querySelectorAll('.preset-card').forEach((card) => {
    card.addEventListener('click', () => selectPreset(card.dataset.preset));
  });
  $('chkAutoAbr').addEventListener('change', (e) => {
    state.autoAbr = e.target.checked;
    refreshHostAggregateStats();
  });
  $('rngBitrate').addEventListener('input', (e) => {
    state.presetId = 'custom';
    state.customPreset.maxBitrateKbps = Number(e.target.value);
    document.querySelectorAll('.preset-card').forEach((c) => c.classList.remove('active'));
    updateEncoderLabels();
    applyLiveParamsToAllPeers();
  });
  $('rngFps').addEventListener('input', (e) => {
    state.presetId = 'custom';
    state.customPreset.maxFramerate = Number(e.target.value);
    document.querySelectorAll('.preset-card').forEach((c) => c.classList.remove('active'));
    updateEncoderLabels();
    applyLiveParamsToAllPeers();
  });
  $('selScale').addEventListener('change', (e) => {
    state.customPreset.scaleResolutionDownBy = Number(e.target.value);
    applyLiveParamsToAllPeers();
  });
  $('selContentHint').addEventListener('change', (e) => {
    state.customPreset.contentHint = e.target.value;
    applyLiveParamsToAllPeers();
  });
  $('selCodec').addEventListener('change', (e) => {
    state.codecPref = e.target.value;
    for (const [, p] of state.peers) applyCodecPreferences(p.videoTx, state.codecPref);
    toast(`Codec preference set to ${e.target.value} (applies to new connections)`);
  });
  $('selAudioPreset').addEventListener('change', (e) => {
    state.audioPreset = e.target.value;
    updateEncoderLabels();
    toast('Audio bitrate preset updated (applies to new connections)');
  });

  $('chkStealthHideMain').addEventListener('change', (e) => {
    state.stealthHideMain = e.target.checked;
    syncViewerUIs();
  });

  // Chat & reactions
  $('chatFormHost').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('chatInputHost').value.trim();
    if (!text) return;
    $('chatInputHost').value = '';
    appendChat('chatFeedHost', state.displayName, text, 'self');
    popup.showComment(state.displayName, text, true);
    broadcastData({ type: 'chat', from: state.displayName, text });
  });
  $('chatFormViewer').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('chatInputViewer').value.trim();
    if (!text) return;
    $('chatInputViewer').value = '';
    appendChat('chatFeedViewer', state.displayName, text, 'self');
    if (state.viewerDc?.readyState === 'open') {
      state.viewerDc.send(JSON.stringify({ type: 'chat', text }));
    }
  });
  document.querySelectorAll('.react-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const emoji = btn.dataset.react;
      if (state.role === 'host') {
        broadcastData({ type: 'reaction', emoji, from: state.displayName });
        popup.showToast(`You reacted ${emoji}`);
      } else if (state.viewerDc?.readyState === 'open') {
        state.viewerDc.send(JSON.stringify({ type: 'reaction', emoji }));
        showFloatingEmoji(emoji);
      }
    });
  });

  // Viewer toolbar controls
  $('btnViewerMute').addEventListener('click', () => {
    state.viewerMuted = !state.viewerMuted;
    $('viewerRemoteVideo').muted = state.viewerMuted;
    $('btnViewerMute').textContent = state.viewerMuted ? 'Muted' : 'Audio On';
    $('btnViewerMute').classList.toggle('active', state.viewerMuted);
  });
  $('viewerVolume').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('viewerRemoteVideo').volume = v;
    $('viewerRemoteVideo').muted = v === 0;
    state.viewerMuted = v === 0;
    $('btnViewerMute').textContent = v === 0 ? 'Muted' : 'Audio On';
  });
  $('btnViewerZoom').addEventListener('click', () => {
    state.viewerZoom = state.viewerZoom === 1 ? 1.5 : state.viewerZoom === 1.5 ? 2 : 1;
    $('viewerRemoteVideo').style.transform = `scale(${state.viewerZoom})`;
    $('btnViewerZoom').textContent = `${state.viewerZoom}×`;
    $('btnViewerZoom').classList.toggle('active', state.viewerZoom > 1);
  });
  $('btnViewerStats').addEventListener('click', () => {
    const el = $('viewerStatsOverlay');
    el.hidden = !el.hidden;
    $('btnViewerStats').classList.toggle('active', !el.hidden);
  });
  $('btnViewerLowData').addEventListener('click', () => {
    if (state.viewerDc?.readyState === 'open') {
      state.viewerDc.send(JSON.stringify({ type: 'low-data-req' }));
      toast('Asked host to switch to lower bandwidth preset');
    }
  });
  $('btnViewerSnap').addEventListener('click', () => {
    const vid = $('viewerRemoteVideo');
    if (!vid.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = vid.videoWidth;
    c.height = vid.videoHeight;
    c.getContext('2d').drawImage(vid, 0, 0);
    const a = document.createElement('a');
    a.download = `veilstream-${Date.now()}.png`;
    a.href = c.toDataURL('image/png');
    a.click();
    toast('Snapshot saved');
  });
  $('btnViewerFullscreen').addEventListener('click', () => {
    const wrap = $('viewerStageWrap');
    if (!document.fullscreenElement) wrap.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  });

  $('btnViewerToggleCam').addEventListener('click', async () => {
    if (!state.viewerCamOn) {
      await enableViewerMedia({ video: true, audio: false });
    } else {
      state.viewerSelfStream?.getVideoTracks().forEach((t) => { t.stop(); state.viewerSelfStream.removeTrack(t); });
      state.viewerCamOn = false;
      $('viewerSelfVideo').srcObject = null;
      $('viewerSelfPlaceholder').hidden = false;
      $('btnViewerToggleCam').textContent = 'Cam Off';
      sendViewerMediaState();
    }
  });
  $('btnViewerToggleMic').addEventListener('click', async () => {
    if (!state.viewerMicOn) {
      await enableViewerMedia({ video: false, audio: true });
    } else {
      state.viewerSelfStream?.getAudioTracks().forEach((t) => { t.enabled = false; t.stop(); state.viewerSelfStream.removeTrack(t); });
      state.viewerMicOn = false;
      $('btnViewerToggleMic').textContent = 'Mic Off';
      sendViewerMediaState();
    }
  });
  $('btnLeaveViewer').addEventListener('click', leaveSession);

  // Manual SDP handshake buttons
  $('btnManualCreateOffer').addEventListener('click', async () => {
    const peer = createHostPeerConnection(state.manualHostPeerId, 'Manual Viewer');
    const offer = await peer.pc.createOffer();
    offer.sdp = mungeOpusSdp(offer.sdp, state.audioPreset);
    await peer.pc.setLocalDescription(offer);
    await waitIceComplete(peer.pc);
    $('manualOfferOut').value = JSON.stringify(peer.pc.localDescription);
    toast('Offer generated — copy and send it to your viewer!');
  });
  $('btnManualAcceptAnswer').addEventListener('click', async () => {
    const peer = state.peers.get(state.manualHostPeerId);
    if (!peer) return toast('Generate an offer first.', 'warn');
    try {
      const sdp = JSON.parse($('manualAnswerIn').value.trim());
      await peer.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      closeModal('modalManual');
      toast('Manual peer connected!');
    } catch {
      toast('Invalid answer JSON.', 'err');
    }
  });
  $('btnManualAcceptOffer').addEventListener('click', async () => {
    try {
      const offer = JSON.parse($('manualOfferIn').value.trim());
      const pc = ensureViewerPeerConnection();
      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      await attachViewerSelfTracks();
      const answer = await pc.createAnswer();
      answer.sdp = mungeOpusSdp(answer.sdp, 'balanced');
      await pc.setLocalDescription(answer);
      await waitIceComplete(pc);
      $('manualAnswerOut').value = JSON.stringify(pc.localDescription);
      toast('Answer ready — copy and send it back to the host!');
    } catch {
      toast('Invalid offer JSON.', 'err');
    }
  });

  // Clean up on page close
  window.addEventListener('beforeunload', () => {
    popup.close();
    state.signaling?.close();
  });
}

function syncSettingsModal() {
  $('setTransport').value = state.settings.transport;
  $('setWsUrl').value = state.settings.wsUrl;
  $('setPopupMode').value = state.settings.popupMode;
  $('setTurnUrl').value = state.settings.turnUrl;
  $('setTurnUser').value = state.settings.turnUser;
  $('setTurnPass').value = state.settings.turnPass;
  updateTransportHintUI();
  openModal('modalSettings');
}

function updateTransportHintUI() {
  const t = $('setTransport').value;
  $('wsUrlWrap').hidden = t !== 'ws';
  const hints = {
    peerjs: 'Uses PeerJS public signaling to match room codes globally. Video & audio flow directly P2P over encrypted WebRTC.',
    broadcast: 'Instant offline mode across two tabs in the SAME browser! Great for testing right now without internet.',
    ws: 'Connects to the included zero-dependency server.js WebSocket server for private LAN or cloud hosting.',
    manual: '100% serverless: copy/paste encrypted SDP Offer & Answer blobs directly between host and viewer.',
  };
  $('transportHint').textContent = hints[t] || '';
}

/* ---------- Boot ---------- */
bindEvents();
updateTransportChip();
updateEncoderLabels();
drawSparkline();
