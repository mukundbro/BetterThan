/* VeilStream — Adaptive Media Engine, Audio Mixer, Codec Tuning & ABR Controller */
import { AUDIO_PRESETS, CODEC_PREFERENCES } from './config.js';

/**
 * Captures display video + optional system/tab audio without DSP muddying music/app audio.
 */
export async function captureScreenWithAudio(preset, { includeAudio = true, selfBrowserSurface = 'exclude' } = {}) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    throw new Error('Screen sharing requires a modern desktop browser (Chrome, Edge, Brave, or Firefox) over HTTPS or http://localhost.');
  }

  const videoConstraints = {
    frameRate: { ideal: preset.maxFramerate, max: Math.max(15, preset.maxFramerate) },
    height: { ideal: preset.maxHeight, max: Math.max(preset.maxHeight, 1080) },
    cursor: 'always',
  };

  const audioConstraints = includeAudio
    ? {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
        sampleRate: 48000,
      }
    : false;

  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: videoConstraints,
    audio: audioConstraints,
    systemAudio: includeAudio ? 'include' : 'exclude',
    selfBrowserSurface,
    surfaceSwitching: 'include',
    monitorTypeSurfaces: 'include',
  });

  const videoTrack = stream.getVideoTracks()[0] || null;
  const audioTracks = stream.getAudioTracks();
  const systemAudioTrack = audioTracks[0] || null;

  if (videoTrack) {
    try {
      videoTrack.contentHint = preset.contentHint || 'detail';
    } catch {
      // unsupported hint
    }
  }

  const settings = videoTrack ? videoTrack.getSettings() : {};
  const displaySurface = settings.displaySurface || 'unknown'; // 'browser' | 'window' | 'monitor'

  return {
    stream,
    videoTrack,
    systemAudioTrack,
    displaySurface,
    hasAudio: Boolean(systemAudioTrack),
    settings,
  };
}

/**
 * Mixes system audio + optional host microphone into a single outgoing WebRTC audio track.
 * Includes independent gain/mute controls and peak VU metering.
 */
export class AudioMixer {
  constructor() {
    this.ctx = null;
    this.dest = null;
    this.systemGain = null;
    this.micGain = null;
    this.systemAnalyser = null;
    this.micAnalyser = null;
    this.systemSource = null;
    this.micSource = null;
    this.micStream = null;
    this.systemVolume = 1;
    this.micVolume = 1;
    this.systemMuted = false;
    this.micMuted = false;
    this.ducked = false;
    this._sysBuf = null;
    this._micBuf = null;
  }

  _ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.dest = this.ctx.createMediaStreamDestination();

      this.systemGain = this.ctx.createGain();
      this.systemAnalyser = this.ctx.createAnalyser();
      this.systemAnalyser.fftSize = 256;
      this.systemGain.connect(this.systemAnalyser);
      this.systemAnalyser.connect(this.dest);
      this._sysBuf = new Uint8Array(this.systemAnalyser.frequencyBinCount);

      this.micGain = this.ctx.createGain();
      this.micAnalyser = this.ctx.createAnalyser();
      this.micAnalyser.fftSize = 256;
      this.micGain.connect(this.micAnalyser);
      this.micAnalyser.connect(this.dest);
      this._micBuf = new Uint8Array(this.micAnalyser.frequencyBinCount);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  attachSystemTrack(track) {
    this._ensureContext();
    if (this.systemSource) {
      try { this.systemSource.disconnect(); } catch {}
      this.systemSource = null;
    }
    if (!track) return;
    const ms = new MediaStream([track]);
    this.systemSource = this.ctx.createMediaStreamSource(ms);
    this.systemSource.connect(this.systemGain);
    this._syncGains();
  }

  async enableMic() {
    this._ensureContext();
    if (this.micStream) return this.micStream.getAudioTracks()[0] || null;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    this.micStream = stream;
    this.micSource = this.ctx.createMediaStreamSource(stream);
    this.micSource.connect(this.micGain);
    this.micMuted = false;
    this._syncGains();
    return stream.getAudioTracks()[0] || null;
  }

  disableMic() {
    if (this.micSource) {
      try { this.micSource.disconnect(); } catch {}
      this.micSource = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    this.micMuted = true;
    this._syncGains();
  }

  setSystemVolume(vol) {
    this.systemVolume = Math.max(0, Math.min(1.5, Number(vol)));
    this._syncGains();
  }

  setMicVolume(vol) {
    this.micVolume = Math.max(0, Math.min(1.5, Number(vol)));
    this._syncGains();
  }

  setSystemMuted(muted) {
    this.systemMuted = Boolean(muted);
    this._syncGains();
  }

  setMicMuted(muted) {
    this.micMuted = Boolean(muted);
    this._syncGains();
  }

  /**
   * Smoothly ducks movie/system audio when a friend speaks so their voice isn't buried.
   */
  setDucked(ducked) {
    this.ducked = Boolean(ducked);
    this._syncGains();
  }

  _syncGains() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const duckMult = this.ducked ? 0.35 : 1;
    this.systemGain.gain.setTargetAtTime(this.systemMuted ? 0 : this.systemVolume * duckMult, now, this.ducked ? 0.08 : 0.32);
    this.micGain.gain.setTargetAtTime(this.micMuted ? 0 : this.micVolume, now, 0.02);
  }

  getMixedTrack() {
    this._ensureContext();
    return this.dest.stream.getAudioTracks()[0] || null;
  }

  _readLevel(analyser, buf) {
    if (!analyser || !buf) return 0;
    analyser.getByteTimeDomainData(buf);
    let sumSq = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      sumSq += v * v;
    }
    return Math.min(1, Math.sqrt(sumSq / buf.length) * 3.2);
  }

  getLevels() {
    if (!this.ctx) return { system: 0, mic: 0 };
    return {
      system: this.systemSource && !this.systemMuted ? this._readLevel(this.systemAnalyser, this._sysBuf) : 0,
      mic: this.micSource && !this.micMuted ? this._readLevel(this.micAnalyser, this._micBuf) : 0,
    };
  }

  destroy() {
    this.disableMic();
    if (this.systemSource) {
      try { this.systemSource.disconnect(); } catch {}
      this.systemSource = null;
    }
    if (this.ctx) {
      try { this.ctx.close(); } catch {}
      this.ctx = null;
    }
  }
}

/**
 * Prioritizes modern codecs (AV1 -> VP9 -> H.264 -> VP8) on a video RTCRtpTransceiver.
 */
export function applyCodecPreferences(transceiver, codecPrefId = 'auto') {
  if (!transceiver || typeof transceiver.setCodecPreferences !== 'function') return;
  if (!window.RTCRtpSender || typeof RTCRtpSender.getCapabilities !== 'function') return;

  const caps = RTCRtpSender.getCapabilities('video');
  if (!caps || !Array.isArray(caps.codecs)) return;

  const pref = CODEC_PREFERENCES[codecPrefId] || CODEC_PREFERENCES.auto;
  const rank = (codec) => {
    const mime = (codec.mimeType || '').toUpperCase();
    for (let i = 0; i < pref.order.length; i++) {
      if (mime === `VIDEO/${pref.order[i]}`) return i;
    }
    return pref.order.length + 1;
  };

  // Preserve RTX / RED / ULPFEC after prioritized video codecs
  const primary = [];
  const aux = [];
  for (const c of caps.codecs) {
    const m = (c.mimeType || '').toLowerCase();
    if (m.endsWith('/rtx') || m.endsWith('/red') || m.endsWith('/ulpfec')) aux.push(c);
    else primary.push(c);
  }
  primary.sort((a, b) => rank(a) - rank(b));

  try {
    transceiver.setCodecPreferences([...primary, ...aux]);
  } catch {
    // browser rejected subset ordering
  }
}

/**
 * Tunes Opus SDP parameters for low-bandwidth silence savings (DTX) & crisp FEC audio.
 */
export function mungeOpusSdp(sdp, audioPresetId = 'balanced') {
  const preset = AUDIO_PRESETS[audioPresetId] || AUDIO_PRESETS.balanced;
  if (!sdp || typeof sdp !== 'string') return sdp;

  const lines = sdp.split(/\r\n/);
  const opusPtMatch = lines
    .map((l) => l.match(/^a=rtpmap:(\d+)\s+opus\/48000/i))
    .find(Boolean);
  if (!opusPtMatch) return sdp;
  const pt = opusPtMatch[1];

  const desiredParams = [
    'minptime=10',
    'useinbandfec=1',
    `usedtx=${preset.dtx ? 1 : 0}`,
    `stereo=${preset.stereo ? 1 : 0}`,
    `sprop-stereo=${preset.stereo ? 1 : 0}`,
    `maxaveragebitrate=${preset.bitrate}`,
  ];

  const fmtpPrefix = `a=fmtp:${pt} `;
  const idx = lines.findIndex((l) => l.startsWith(fmtpPrefix));
  if (idx !== -1) {
    const existing = lines[idx].slice(fmtpPrefix.length).trim();
    const map = new Map();
    for (const part of existing.split(';')) {
      const [k, v] = part.trim().split('=');
      if (k) map.set(k.toLowerCase(), v ?? '');
    }
    for (const kv of desiredParams) {
      const [k, v] = kv.split('=');
      map.set(k, v);
    }
    const merged = Array.from(map.entries()).map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(';');
    lines[idx] = `${fmtpPrefix}${merged}`;
  } else {
    const rtpmapIdx = lines.findIndex((l) => l.startsWith(`a=rtpmap:${pt} `));
    if (rtpmapIdx !== -1) {
      lines.splice(rtpmapIdx + 1, 0, `${fmtpPrefix}${desiredParams.join(';')}`);
    }
  }
  return lines.join('\r\n');
}

/**
 * Applies bitrate, framerate, resolution scale, and degradationPreference live on a video sender.
 */
export async function applyVideoSenderParams(sender, preset, dynamicOverride = null) {
  if (!sender || !sender.track || sender.track.kind !== 'video') return;
  try {
    sender.track.contentHint = preset.contentHint || 'detail';
  } catch {}

  const targetKbps = dynamicOverride?.maxBitrateKbps ?? preset.maxBitrateKbps;
  const targetFps = dynamicOverride?.maxFramerate ?? preset.maxFramerate;
  const targetScale = dynamicOverride?.scaleResolutionDownBy ?? preset.scaleResolutionDownBy ?? 1;

  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = Math.round(Math.max(120, targetKbps) * 1000);
    params.encodings[0].maxFramerate = Math.max(5, Math.min(60, Math.round(targetFps)));
    params.encodings[0].scaleResolutionDownBy = Math.max(1, Math.min(4, Number(targetScale)));
    if ('networkPriority' in params.encodings[0]) {
      params.encodings[0].priority = 'high';
    }
    params.degradationPreference = preset.degradationPreference || 'balanced';
    await sender.setParameters(params);
  } catch {
    // Some browsers throw if track isn't negotiated yet
  }
}

/**
 * Polls RTCPeerConnection.getStats() to emit real bitrate/FPS/loss/RTT/codec metrics
 * and optionally run a smooth Auto-ABR loop for host outbound video.
 */
export class PeerStatsTracker {
  constructor(pc, { role = 'host', peerId, getTargetPreset, isAbrEnabled, onStats, onAbrAdjust }) {
    this.pc = pc;
    this.role = role;
    this.peerId = peerId;
    this.getTargetPreset = getTargetPreset;
    this.isAbrEnabled = isAbrEnabled;
    this.onStats = onStats;
    this.onAbrAdjust = onAbrAdjust;

    this._timer = null;
    this._prevVideoBytes = 0;
    this._prevAudioBytes = 0;
    this._prevTs = 0;
    this._prevPacketsLost = 0;
    this._prevPacketsTotal = 0;
    this._goodStreak = 0;
    this._abrFactor = 1.0; // 0.25 .. 1.0
    this.totalBytes = 0;
    this.lastMetrics = null;
  }

  start(intervalMs = 1500) {
    this.stop();
    this._timer = setInterval(() => this._sample(), intervalMs);
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  resetAbr() {
    this._abrFactor = 1.0;
    this._goodStreak = 0;
  }

  async _sample() {
    if (!this.pc || this.pc.connectionState === 'closed') return;
    let report;
    try { report = await this.pc.getStats(); } catch { return; }

    let videoBytes = 0;
    let audioBytes = 0;
    let ts = 0;
    let width = 0;
    let height = 0;
    let fps = 0;
    let codec = '—';
    let rttMs = 0;
    let packetsLost = 0;
    let packetsTotal = 0;
    let qualityLimitationReason = 'none';
    let framesDropped = 0;
    let codecId = null;

    const codecs = new Map();
    report.forEach((s) => {
      if (s.type === 'codec') codecs.set(s.id, s.mimeType || '');
      if (s.type === 'candidate-pair' && s.state === 'succeeded' && s.nominated) {
        if (typeof s.currentRoundTripTime === 'number') rttMs = Math.round(s.currentRoundTripTime * 1000);
      }
      if (this.role === 'host' && s.type === 'outbound-rtp' && s.kind === 'video') {
        videoBytes = s.bytesSent || 0;
        ts = s.timestamp || 0;
        width = s.frameWidth || width;
        height = s.frameHeight || height;
        fps = Math.round(s.framesPerSecond || 0);
        codecId = s.codecId || codecId;
        qualityLimitationReason = s.qualityLimitationReason || 'none';
        packetsTotal += s.packetsSent || 0;
      }
      if (this.role === 'host' && s.type === 'outbound-rtp' && s.kind === 'audio') {
        audioBytes = s.bytesSent || 0;
      }
      if (this.role === 'host' && s.type === 'remote-inbound-rtp' && s.kind === 'video') {
        packetsLost += Math.max(0, s.packetsLost || 0);
        if (typeof s.roundTripTime === 'number') rttMs = Math.round(s.roundTripTime * 1000);
      }
      if (this.role === 'viewer' && s.type === 'inbound-rtp' && s.kind === 'video') {
        videoBytes = s.bytesReceived || 0;
        ts = s.timestamp || 0;
        width = s.frameWidth || width;
        height = s.frameHeight || height;
        fps = Math.round(s.framesPerSecond || 0);
        codecId = s.codecId || codecId;
        packetsLost += Math.max(0, s.packetsLost || 0);
        packetsTotal += (s.packetsReceived || 0) + Math.max(0, s.packetsLost || 0);
        framesDropped = s.framesDropped || 0;
      }
      if (this.role === 'viewer' && s.type === 'inbound-rtp' && s.kind === 'audio') {
        audioBytes = s.bytesReceived || 0;
      }
    });

    if (codecId && codecs.has(codecId)) {
      codec = codecs.get(codecId).replace(/^video\//i, '').toUpperCase();
    }

    let videoKbps = 0;
    let audioKbps = 0;
    let lossPct = 0;
    if (this._prevTs > 0 && ts > this._prevTs) {
      const dt = (ts - this._prevTs) / 1000;
      videoKbps = Math.max(0, Math.round(((videoBytes - this._prevVideoBytes) * 8) / (dt * 1000)));
      audioKbps = Math.max(0, Math.round(((audioBytes - this._prevAudioBytes) * 8) / (dt * 1000)));
      const dLost = Math.max(0, packetsLost - this._prevPacketsLost);
      const dTot = Math.max(0, packetsTotal - this._prevPacketsTotal);
      if (dTot > 0) lossPct = Math.min(100, (dLost / dTot) * 100);
    }

    this._prevVideoBytes = videoBytes;
    this._prevAudioBytes = audioBytes;
    this._prevTs = ts;
    this._prevPacketsLost = packetsLost;
    this._prevPacketsTotal = packetsTotal;
    this.totalBytes = videoBytes + audioBytes;

    const metrics = {
      peerId: this.peerId,
      videoKbps,
      audioKbps,
      totalKbps: videoKbps + audioKbps,
      fps,
      width,
      height,
      codec,
      rttMs,
      lossPct: Number(lossPct.toFixed(1)),
      framesDropped,
      qualityLimitationReason,
      totalBytes: this.totalBytes,
      abrFactor: this._abrFactor,
    };
    this.lastMetrics = metrics;

    if (this.onStats) this.onStats(metrics);

    // Host Auto-ABR smooth congestion adaptation
    if (this.role === 'host' && this.isAbrEnabled && this.isAbrEnabled() && this.onAbrAdjust) {
      const preset = this.getTargetPreset();
      if (!preset) return;
      const congested = lossPct >= 4.5 || rttMs >= 280 || qualityLimitationReason === 'bandwidth';
      const severe = lossPct >= 10 || rttMs >= 450;

      if (severe && this._abrFactor > 0.25) {
        this._abrFactor = Math.max(0.25, this._abrFactor * 0.7);
        this._goodStreak = 0;
        this._emitAbr(preset);
      } else if (congested && this._abrFactor > 0.3) {
        this._abrFactor = Math.max(0.3, this._abrFactor * 0.85);
        this._goodStreak = 0;
        this._emitAbr(preset);
      } else if (!congested && lossPct < 1.5 && (rttMs === 0 || rttMs < 180)) {
        this._goodStreak++;
        if (this._goodStreak >= 4 && this._abrFactor < 1.0) {
          this._abrFactor = Math.min(1.0, this._abrFactor + 0.12);
          this._goodStreak = 0;
          this._emitAbr(preset);
        }
      } else {
        this._goodStreak = 0;
      }
    }
  }

  _emitAbr(preset) {
    const scaledBitrate = Math.max(200, Math.round(preset.maxBitrateKbps * this._abrFactor));
    let extraScale = preset.scaleResolutionDownBy || 1;
    let scaledFps = preset.maxFramerate;
    if (this._abrFactor < 0.45) {
      extraScale = Math.max(extraScale, 2.0);
      scaledFps = Math.min(scaledFps, 15);
    } else if (this._abrFactor < 0.7) {
      extraScale = Math.max(extraScale, 1.5);
      scaledFps = Math.min(scaledFps, 24);
    }
    this.onAbrAdjust({
      factor: this._abrFactor,
      maxBitrateKbps: scaledBitrate,
      maxFramerate: scaledFps,
      scaleResolutionDownBy: extraScale,
    });
  }
}

/**
 * Tracks audio activity on viewer streams so the stealth popup glows when someone speaks.
 */
export class VoiceActivityWatcher {
  constructor(onChange) {
    this.onChange = onChange;
    this.ctx = null;
    this.entries = new Map(); // peerId -> { source, analyser, buf, speaking }
    this._timer = null;
  }

  attach(peerId, stream) {
    this.detach(peerId);
    if (!stream || stream.getAudioTracks().length === 0) return;
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        this.ctx = new AC();
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      const source = this.ctx.createMediaStreamSource(stream);
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      this.entries.set(peerId, {
        source,
        analyser,
        buf: new Uint8Array(analyser.frequencyBinCount),
        speaking: false,
      });
      if (!this._timer) {
        this._timer = setInterval(() => this._tick(), 140);
      }
    } catch {
      // ignore audio context errors
    }
  }

  detach(peerId) {
    const entry = this.entries.get(peerId);
    if (entry) {
      try { entry.source.disconnect(); } catch {}
      this.entries.delete(peerId);
    }
    if (this.entries.size === 0 && this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _tick() {
    for (const [peerId, e] of this.entries) {
      e.analyser.getByteTimeDomainData(e.buf);
      let sumSq = 0;
      for (let i = 0; i < e.buf.length; i++) {
        const v = (e.buf[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / e.buf.length);
      const nowSpeaking = rms > 0.045;
      if (nowSpeaking !== e.speaking) {
        e.speaking = nowSpeaking;
        if (this.onChange) this.onChange(peerId, nowSpeaking);
      }
    }
  }

  destroy() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    this.entries.forEach((e) => { try { e.source.disconnect(); } catch {} });
    this.entries.clear();
    if (this.ctx) {
      try { this.ctx.close(); } catch {}
      this.ctx = null;
    }
  }
}
