/* VeilStream — Quality Profiles, Codec Rules & Shared Constants */
export const APP_VERSION = '1.0.0';

export const VIDEO_PRESETS = {
  ultra: {
    id: 'ultra',
    label: 'Ultra Saver',
    badge: 'LOW DATA',
    desc: 'Best for weak hotspot or mobile data',
    maxHeight: 480,
    maxFramerate: 15,
    maxBitrateKbps: 350,
    scaleResolutionDownBy: 1.5,
    contentHint: 'text',
    degradationPreference: 'maintain-resolution',
  },
  text: {
    id: 'text',
    label: 'Crisp Text',
    badge: 'SMART HD',
    desc: '1080p sharp code/slides at tiny bitrate',
    maxHeight: 1080,
    maxFramerate: 12,
    maxBitrateKbps: 900,
    scaleResolutionDownBy: 1,
    contentHint: 'detail',
    degradationPreference: 'maintain-resolution',
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    badge: 'RECOMMENDED',
    desc: 'Smooth 720p30 for apps, videos & calls',
    maxHeight: 720,
    maxFramerate: 30,
    maxBitrateKbps: 1400,
    scaleResolutionDownBy: 1,
    contentHint: 'motion',
    degradationPreference: 'balanced',
  },
  cinema: {
    id: 'cinema',
    label: 'Smooth HD',
    badge: 'HIGH QUALITY',
    desc: '1080p60 for movies, demos & gameplay',
    maxHeight: 1080,
    maxFramerate: 60,
    maxBitrateKbps: 3500,
    scaleResolutionDownBy: 1,
    contentHint: 'motion',
    degradationPreference: 'maintain-framerate',
  },
  custom: {
    id: 'custom',
    label: 'Custom',
    badge: 'MANUAL',
    desc: 'Your exact bitrate, FPS & resolution scale',
    maxHeight: 1080,
    maxFramerate: 30,
    maxBitrateKbps: 1200,
    scaleResolutionDownBy: 1,
    contentHint: 'detail',
    degradationPreference: 'balanced',
  },
};

export const AUDIO_PRESETS = {
  voice: {
    id: 'voice',
    label: 'Voice Saver (24 kbps mono)',
    bitrate: 24000,
    stereo: 0,
    dtx: 1,
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced Stereo (64 kbps)',
    bitrate: 64000,
    stereo: 1,
    dtx: 1,
  },
  hifi: {
    id: 'hifi',
    label: 'Hi-Fi Audio (128 kbps stereo)',
    bitrate: 128000,
    stereo: 1,
    dtx: 0,
  },
};

export const CODEC_PREFERENCES = {
  auto: { id: 'auto', label: 'Auto (AV1 → VP9 → H.264)', order: ['AV1', 'VP9', 'H264', 'VP8'] },
  AV1: { id: 'AV1', label: 'AV1 (Best compression)', order: ['AV1', 'VP9', 'H264', 'VP8'] },
  VP9: { id: 'VP9', label: 'VP9 (Great screen clarity)', order: ['VP9', 'AV1', 'H264', 'VP8'] },
  H264: { id: 'H264', label: 'H.264 (Hardware / Low CPU)', order: ['H264', 'VP9', 'AV1', 'VP8'] },
  VP8: { id: 'VP8', label: 'VP8 (Max compatibility)', order: ['VP8', 'VP9', 'H264', 'AV1'] },
};

export const VIEWER_CAM_CONSTRAINTS = {
  video: {
    width: { ideal: 320, max: 480 },
    height: { ideal: 240, max: 360 },
    frameRate: { ideal: 15, max: 24 },
  },
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
};

export const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export const PEERJS_CDN = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';

export function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let a = '';
  let b = '';
  const rand = new Uint32Array(8);
  crypto.getRandomValues(rand);
  for (let i = 0; i < 4; i++) {
    a += chars[rand[i] % chars.length];
    b += chars[rand[i + 4] % chars.length];
  }
  return `${a}-${b}`;
}

export function normalizeRoomCode(code) {
  return String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 16);
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 MB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function kbpsToMBPerHour(kbps) {
  // 1 kbps = 1000 bits/s = 125 B/s => * 3600 = 450,000 B/hr => / (1024*1024) ≈ 0.429 MB/hr
  return Math.round((kbps * 3600 * 1000) / (8 * 1024 * 1024));
}

export function loadSavedSettings() {
  try {
    const raw = localStorage.getItem('veilstream_settings_v1');
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

export function saveSettings(obj) {
  try {
    localStorage.setItem('veilstream_settings_v1', JSON.stringify(obj));
  } catch {
    // ignore storage errors
  }
}
