/* Lowkey — Invisible "Stealth" Viewer Popup Manager
 *
 * Features:
 *  - Tiny click-to-expand mode (super compact pill during movies!)
 *  - Floating COMMENT-ONLY text overlay so host sees only incoming text cleanly
 *  - Quick inline chat drawer & reply box inside the popup
 *  - Voice-activity speaking rings + Auto-Duck movie toggle button
 *  - Priority fallback chain:
 *      1. Document Picture-in-Picture (Chromium always-on-top floating window)
 *      2. Detached Browser Popup Window (separate OS window — invisible in Tab/Window share)
 *      3. Native Video PiP (canvas-composited fallback)
 */

const POPUP_STYLES = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  :root {
    --bg: #090c12;
    --panel: rgba(16, 20, 29, 0.96);
    --border: rgba(255, 255, 255, 0.1);
    --accent: #22d3ee;
    --ok: #10b981;
    --warn: #f59e0b;
    --danger: #fb7185;
    --text: #eef2f7;
    --muted: #93a1b5;
  }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: var(--bg); color: var(--text);
    font-family: 'Inter', system-ui, -apple-system, sans-serif;
    user-select: none;
  }
  .shell {
    display: flex; flex-direction: column; width: 100%; height: 100%;
    position: relative; transition: opacity 0.18s ease;
  }

  /* Compact / Tiny Pill Mode — click to expand! */
  .mini-pill {
    display: none; width: 100%; height: 100%;
    align-items: center; justify-content: space-between; gap: 8px;
    padding: 0 12px; cursor: pointer;
    background: linear-gradient(135deg, rgba(14, 19, 29, 0.98), rgba(10, 28, 36, 0.96));
    border: 1px solid rgba(34, 211, 238, 0.35);
    border-radius: 0;
  }
  .shell.compact .mini-pill { display: flex; }
  .shell.compact .full-ui { display: none; }
  .mini-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
  .mini-title { font-size: 12px; font-weight: 700; color: #e2e8f0; white-space: nowrap; }
  .mini-comment {
    font-size: 11.5px; color: #cffafe; white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis; flex: 1;
    background: rgba(34, 211, 238, 0.14); padding: 3px 8px; border-radius: 999px;
    border: 1px solid rgba(34, 211, 238, 0.28);
  }
  .mini-comment:empty { display: none; }
  .mini-badge {
    font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 999px;
    background: rgba(16, 185, 129, 0.2); color: #6ee7b7; flex-shrink: 0;
  }
  .mini-badge.unread {
    background: var(--accent); color: #041318;
  }

  .full-ui { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; }

  .topbar {
    display: flex; align-items: center; justify-content: space-between;
    padding: 6px 8px; gap: 6px;
    background: rgba(14, 18, 27, 0.96);
    border-bottom: 1px solid var(--border);
    font-size: 11px; flex-shrink: 0;
  }
  .brand-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .dot {
    width: 7px; height: 7px; border-radius: 50%; background: var(--ok);
    box-shadow: 0 0 8px var(--ok); flex-shrink: 0;
  }
  .dot.warn { background: var(--warn); box-shadow: 0 0 8px var(--warn); }
  .guard-pill {
    font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .guard-pill.ok { color: #6ee7b7; }
  .guard-pill.warn { color: #fcd34d; }
  .stats-mini {
    font-family: 'JetBrains Mono', ui-monospace, monospace;
    font-size: 10px; color: var(--muted); white-space: nowrap;
  }
  .warn-strip {
    display: none; padding: 4px 8px; font-size: 10px; line-height: 1.3;
    background: rgba(245, 158, 11, 0.16); color: #fde68a;
    border-bottom: 1px solid rgba(245, 158, 11, 0.25); flex-shrink: 0;
  }
  .warn-strip.show { display: block; }

  .stage {
    position: relative; flex: 1; display: flex; flex-direction: column; min-height: 0; overflow: hidden;
  }
  .grid {
    flex: 1; display: grid; gap: 6px; padding: 6px;
    overflow: hidden; min-height: 0;
    grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
    grid-auto-rows: 1fr;
  }
  .grid.spotlight { grid-template-columns: 1fr; grid-template-rows: 1fr; }
  .empty {
    grid-column: 1 / -1; display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: 5px;
    color: var(--muted); font-size: 11.5px; text-align: center; padding: 10px;
    border: 1px dashed rgba(255,255,255,0.12); border-radius: 10px;
  }
  .empty small { font-size: 10px; opacity: 0.78; line-height: 1.35; }
  .tile {
    position: relative; background: #141925; border-radius: 10px;
    overflow: hidden; border: 1.5px solid rgba(255,255,255,0.08);
    display: flex; align-items: center; justify-content: center;
    cursor: pointer; transition: border-color 0.16s ease, box-shadow 0.16s ease;
  }
  .tile.speaking {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px rgba(34, 211, 238, 0.26), inset 0 0 18px rgba(34, 211, 238, 0.14);
  }
  .tile video {
    width: 100%; height: 100%; object-fit: cover; display: block;
    background: #0d1018;
  }
  .tile.cam-off video { opacity: 0; position: absolute; }
  .avatar { display: flex; flex-direction: column; align-items: center; gap: 6px; }
  .avatar-circle {
    width: 44px; height: 44px; border-radius: 50%;
    background: linear-gradient(135deg, #1d3247, #164e63);
    border: 1px solid rgba(34,211,238,0.35);
    display: flex; align-items: center; justify-content: center;
    font-weight: 700; font-size: 15px; color: #cffafe;
  }
  .tile.speaking .avatar-circle {
    box-shadow: 0 0 0 4px rgba(34, 211, 238, 0.24);
    animation: pulseRing 1.1s ease-in-out infinite;
  }
  @keyframes pulseRing {
    0%, 100% { transform: scale(1); }
    50% { transform: scale(1.06); }
  }
  .tile-label {
    position: absolute; left: 6px; right: 6px; bottom: 5px;
    display: flex; align-items: center; justify-content: space-between; gap: 4px;
    pointer-events: none;
  }
  .name-chip {
    background: rgba(8, 10, 15, 0.76); backdrop-filter: blur(6px);
    padding: 2px 6px; border-radius: 6px; font-size: 10px; font-weight: 600;
    color: #f8fafc; max-width: 82%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .badge-chip {
    background: rgba(251, 113, 133, 0.85); color: #fff; font-size: 9px;
    font-weight: 700; padding: 1px 5px; border-radius: 5px;
  }

  /* Floating Comment-Only Text Overlay (shows ONLY the text message cleanly!) */
  .comment-overlay {
    position: absolute; left: 8px; right: 8px; bottom: 8px;
    display: flex; flex-direction: column; gap: 4px;
    pointer-events: none; z-index: 15;
  }
  .comment-bubble {
    align-self: flex-start; max-width: 96%;
    padding: 5px 10px; border-radius: 10px;
    background: rgba(6, 9, 15, 0.82); backdrop-filter: blur(8px);
    border: 1px solid rgba(34, 211, 238, 0.34);
    color: #f8fafc; font-size: 12px; font-weight: 500; line-height: 1.32;
    text-shadow: 0 1px 2px rgba(0,0,0,0.65);
    animation: fadeUp 0.2s ease;
    transition: opacity 0.4s ease;
  }
  .comment-bubble.fading { opacity: 0; }
  @keyframes fadeUp {
    from { opacity: 0; transform: translateY(6px); }
    to { opacity: 1; transform: translateY(0); }
  }

  /* Slide-up Chat Drawer inside popup */
  .chat-drawer {
    display: none; flex-direction: column; gap: 6px;
    background: rgba(11, 14, 22, 0.98);
    border-top: 1px solid var(--border);
    padding: 6px 8px; height: 118px; flex-shrink: 0;
  }
  .chat-drawer.open { display: flex; }
  .chat-list {
    flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 4px;
    font-size: 11.5px; padding-right: 2px;
  }
  .chat-item { line-height: 1.32; color: #e2e8f0; }
  .chat-item strong { color: #67e8f9; font-weight: 700; margin-right: 5px; font-size: 10.5px; }
  .chat-item.self strong { color: #6ee7b7; }
  .chat-reply { display: flex; gap: 5px; }
  .chat-reply input {
    flex: 1; background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.14);
    border-radius: 7px; color: #fff; padding: 4px 8px; font-size: 11.5px; outline: none;
    user-select: text;
  }
  .chat-reply input:focus { border-color: var(--accent); }

  .controls {
    display: flex; align-items: center; justify-content: space-between;
    padding: 5px 7px; gap: 4px;
    background: rgba(14, 18, 27, 0.96);
    border-top: 1px solid var(--border); flex-shrink: 0;
  }
  .btn-group { display: flex; align-items: center; gap: 4px; }
  button {
    border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.06);
    color: var(--text); border-radius: 7px; padding: 4px 7px;
    font-size: 10.5px; font-weight: 600; cursor: pointer;
    transition: background 0.14s ease, border-color 0.14s ease;
    white-space: nowrap;
  }
  button:hover { background: rgba(255,255,255,0.14); }
  button.active {
    background: rgba(34, 211, 238, 0.22); border-color: rgba(34, 211, 238, 0.48); color: #a5f3fc;
  }
  button.ok-active {
    background: rgba(16, 185, 129, 0.2); border-color: rgba(16, 185, 129, 0.45); color: #6ee7b7;
  }
  button.danger {
    background: rgba(251, 113, 133, 0.18); border-color: rgba(251, 113, 133, 0.4); color: #fecdd3;
  }
  button.danger:hover { background: rgba(251, 113, 133, 0.34); }
  .opacity-wrap {
    display: flex; align-items: center; gap: 3px; font-size: 10px; color: var(--muted);
  }
  .opacity-wrap input { width: 42px; accent-color: var(--accent); cursor: pointer; }
`;

export class StealthPopupManager {
  constructor({ onStopShare, onToggleDeafen, onToggleAutoDuck, onSendChat, onOpenStateChange }) {
    this.onStopShare = onStopShare || (() => {});
    this.onToggleDeafen = onToggleDeafen || (() => {});
    this.onToggleAutoDuck = onToggleAutoDuck || (() => {});
    this.onSendChat = onSendChat || (() => {});
    this.onOpenStateChange = onOpenStateChange || (() => {});

    this.mode = null; // 'doc-pip' | 'window' | 'native-pip' | null
    this.win = null;
    this.deafened = false;
    this.autoDuck = true;
    this.compact = false;
    this.chatOpen = false;
    this.unreadCount = 0;
    this.spotlightPeerId = null;
    this.guardStatus = { level: 'idle', label: 'Lowkey · Hidden' };
    this.statsText = '— kbps';
    this._viewers = new Map();
    this._tileEls = new Map();
    this._chatHistory = [];
    this._lastCommentText = '';

    // Fallback native video PiP canvas
    this._pipCanvas = null;
    this._pipCtx = null;
    this._pipVideo = null;
    this._pipRaf = null;
    this._hiddenVideos = new Map();
    this._miniTimer = null;
  }

  get isOpen() {
    if (this.mode === 'native-pip') return Boolean(document.pictureInPictureElement === this._pipVideo);
    return Boolean(this.win && !this.win.closed);
  }

  static getSupportedModes() {
    return {
      docPip: Boolean(window.documentPictureInPicture && typeof window.documentPictureInPicture.requestWindow === 'function'),
      popupWindow: true,
      nativePip: Boolean(document.pictureInPictureEnabled && HTMLCanvasElement.prototype.captureStream),
    };
  }

  async open({ preferred = 'auto', startCompact = false } = {}) {
    if (this.isOpen) {
      if (this.compact && !startCompact) this._setCompact(false);
      try { this.win?.focus(); } catch {}
      return this.mode;
    }

    const support = StealthPopupManager.getSupportedModes();
    const w = startCompact ? 300 : 400;
    const h = startCompact ? 56 : 290;
    this.compact = Boolean(startCompact);

    if ((preferred === 'auto' || preferred === 'doc-pip') && support.docPip) {
      try {
        const pipWin = await window.documentPictureInPicture.requestWindow({
          width: w,
          height: h,
          disallowReturnToOpener: false,
        });
        this._setupWindow(pipWin, 'doc-pip');
        return 'doc-pip';
      } catch {
        // fall through
      }
    }

    if (preferred === 'auto' || preferred === 'window') {
      const pop = window.open(
        'about:blank',
        'lowkey_stealth_popup',
        `popup=yes,width=${w},height=${h},menubar=no,toolbar=no,location=no,status=no,resizable=yes`
      );
      if (pop) {
        this._setupWindow(pop, 'window');
        return 'window';
      }
    }

    if (support.nativePip) {
      await this._openNativePip();
      return 'native-pip';
    }

    throw new Error('Could not open stealth popup. Allow popups for this site or use Chrome/Edge/Brave for Always-On-Top Document PiP.');
  }

  _setCompact(isCompact) {
    this.compact = Boolean(isCompact);
    if (!this.win || this.win.closed) return;
    const shell = this.win.document.getElementById('shell');
    if (shell) shell.classList.toggle('compact', this.compact);
    try {
      if (this.compact) {
        this.win.resizeTo(300, 62);
      } else {
        this.win.resizeTo(400, this.chatOpen ? 390 : 290);
        this.unreadCount = 0;
        this._syncMiniBadge();
      }
    } catch {
      // Document PiP may ignore resizeTo on some OSes, layout still collapses cleanly
    }
  }

  _setupWindow(win, mode) {
    this.win = win;
    this.mode = mode;
    const doc = win.document;
    doc.title = 'Lowkey — Stealth Popup';
    doc.head.innerHTML = '';
    const style = doc.createElement('style');
    style.textContent = POPUP_STYLES;
    doc.head.appendChild(style);

    doc.body.innerHTML = `
      <div class="shell${this.compact ? ' compact' : ''}" id="shell">
        <!-- Tiny collapsed pill (click anywhere to expand!) -->
        <div class="mini-pill" id="miniPill" title="Click to expand Lowkey popup">
          <div class="mini-left">
            <span class="dot" id="miniDot"></span>
            <span class="mini-title">Lowkey</span>
            <span class="mini-comment" id="miniComment"></span>
          </div>
          <span class="mini-badge" id="miniBadge">0 live</span>
        </div>

        <!-- Full expanded stealth UI -->
        <div class="full-ui">
          <div class="topbar">
            <div class="brand-row">
              <span class="dot" id="guardDot"></span>
              <span class="guard-pill ok" id="guardLabel">Lowkey Hidden</span>
            </div>
            <div class="btn-group">
              <span class="stats-mini" id="statsMini">— kbps</span>
              <button id="btnTiny" title="Shrink to tiny pill">Tiny</button>
            </div>
          </div>

          <div class="warn-strip" id="warnStrip">
            Entire Screen shared — drag popup to a 2nd monitor, or switch to Tab / Window share so viewers can't see it.
          </div>

          <div class="stage">
            <div class="grid" id="grid"></div>
            <!-- Comment-only text overlay (never shows chrome or big boxes!) -->
            <div class="comment-overlay" id="commentOverlay"></div>
          </div>

          <div class="chat-drawer" id="chatDrawer">
            <div class="chat-list" id="chatList"></div>
            <form class="chat-reply" id="chatReplyForm">
              <input type="text" id="chatReplyInput" placeholder="Reply quietly…" maxlength="200" autocomplete="off" />
              <button type="submit" class="active">Send</button>
            </form>
          </div>

          <div class="controls">
            <div class="btn-group">
              <button id="btnDeafen" title="Mute/Unmute viewers">Audio</button>
              <button id="btnDuck" class="ok-active" title="Automatically lower movie/screen volume when someone speaks">Duck</button>
              <button id="btnChat" title="Open/close quick chat">Chat</button>
              <label class="opacity-wrap" title="Popup opacity">
                <span>Dim</span>
                <input id="opacitySlider" type="range" min="0.45" max="1" step="0.05" value="1" />
              </label>
            </div>
            <button id="btnStop" class="danger" title="Stop sharing screen">Stop</button>
          </div>
        </div>
      </div>
    `;

    this._tileEls.clear();
    const shell = doc.getElementById('shell');

    doc.getElementById('miniPill').addEventListener('click', () => this._setCompact(false));
    doc.getElementById('btnTiny').addEventListener('click', () => this._setCompact(true));

    doc.getElementById('btnDeafen').addEventListener('click', () => {
      this.deafened = !this.deafened;
      this._syncDeafenUI();
      this.onToggleDeafen(this.deafened);
    });
    doc.getElementById('btnDuck').addEventListener('click', () => {
      this.autoDuck = !this.autoDuck;
      this._syncDuckUI();
      this.onToggleAutoDuck(this.autoDuck);
    });
    doc.getElementById('btnChat').addEventListener('click', () => {
      this.chatOpen = !this.chatOpen;
      doc.getElementById('chatDrawer').classList.toggle('open', this.chatOpen);
      doc.getElementById('btnChat').classList.toggle('active', this.chatOpen);
      if (this.chatOpen) {
        this.unreadCount = 0;
        this._syncMiniBadge();
        doc.getElementById('btnChat').textContent = 'Chat';
        doc.getElementById('chatReplyInput').focus();
      }
      try {
        this.win.resizeTo(400, this.chatOpen ? 390 : 290);
      } catch {}
    });
    doc.getElementById('chatReplyForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = doc.getElementById('chatReplyInput');
      const txt = inp.value.trim();
      if (!txt) return;
      inp.value = '';
      this.onSendChat(txt);
    });
    doc.getElementById('opacitySlider').addEventListener('input', (e) => {
      shell.style.opacity = e.target.value;
    });
    doc.getElementById('btnStop').addEventListener('click', () => {
      this.onStopShare();
    });

    const handleClose = () => {
      if (this.win === win) {
        this.win = null;
        this.mode = null;
        this._tileEls.clear();
        this.onOpenStateChange(false, null);
      }
    };
    win.addEventListener('pagehide', handleClose);
    win.addEventListener('beforeunload', handleClose);

    this._syncGuardUI();
    this._syncDeafenUI();
    this._syncDuckUI();
    this._syncStatsUI();
    this._syncMiniBadge();
    this._renderChatHistory();
    this._renderTiles();
    this.onOpenStateChange(true, mode);
  }

  async _openNativePip() {
    if (!this._pipCanvas) {
      this._pipCanvas = document.createElement('canvas');
      this._pipCanvas.width = 640;
      this._pipCanvas.height = 360;
      this._pipCtx = this._pipCanvas.getContext('2d');
      this._pipVideo = document.createElement('video');
      this._pipVideo.muted = true;
      this._pipVideo.playsInline = true;
      this._pipVideo.srcObject = this._pipCanvas.captureStream(15);
      this._pipVideo.addEventListener('leavepictureinpicture', () => {
        if (this.mode === 'native-pip') {
          this.mode = null;
          if (this._pipRaf) cancelAnimationFrame(this._pipRaf);
          this._pipRaf = null;
          this.onOpenStateChange(false, null);
        }
      });
    }

    this.mode = 'native-pip';
    this._syncHiddenVideos();
    this._drawNativePipFrame();
    await this._pipVideo.play();
    await this._pipVideo.requestPictureInPicture();
    this.onOpenStateChange(true, 'native-pip');
  }

  _syncHiddenVideos() {
    for (const [id, v] of this._hiddenVideos) {
      if (!this._viewers.has(id)) {
        v.srcObject = null;
        this._hiddenVideos.delete(id);
      }
    }
    for (const [id, info] of this._viewers) {
      if (!this._hiddenVideos.has(id)) {
        const v = document.createElement('video');
        v.muted = true;
        v.playsInline = true;
        v.autoplay = true;
        this._hiddenVideos.set(id, v);
      }
      const v = this._hiddenVideos.get(id);
      if (v.srcObject !== info.stream && info.stream) {
        v.srcObject = info.stream;
        v.play().catch(() => {});
      }
    }
  }

  _drawNativePipFrame() {
    if (this.mode !== 'native-pip' || !this._pipCtx) return;
    const ctx = this._pipCtx;
    const W = this._pipCanvas.width;
    const H = this._pipCanvas.height;
    ctx.fillStyle = '#090c12';
    ctx.fillRect(0, 0, W, H);

    const list = Array.from(this._viewers.entries());
    if (list.length === 0) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 20px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Lowkey · Waiting for friends…', W / 2, H / 2 - 6);
    } else {
      const cols = list.length === 1 ? 1 : list.length <= 4 ? 2 : 3;
      const rows = Math.ceil(list.length / cols);
      const pad = 8;
      const tw = (W - pad * (cols + 1)) / cols;
      const th = (H - pad * (rows + 1)) / rows;
      list.forEach(([id, info], idx) => {
        const c = idx % cols;
        const r = Math.floor(idx / cols);
        const x = pad + c * (tw + pad);
        const y = pad + r * (th + pad);
        ctx.fillStyle = '#141925';
        ctx.fillRect(x, y, tw, th);
        const vid = this._hiddenVideos.get(id);
        if (info.camOn && vid && vid.readyState >= 2) {
          ctx.drawImage(vid, x, y, tw, th);
        } else {
          ctx.fillStyle = '#22d3ee';
          ctx.font = 'bold 28px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText((info.name || 'V').slice(0, 2).toUpperCase(), x + tw / 2, y + th / 2 + 10);
        }
        if (info.speaking) {
          ctx.strokeStyle = '#22d3ee';
          ctx.lineWidth = 4;
          ctx.strokeRect(x + 2, y + 2, tw - 4, th - 4);
        }
      });
    }

    // Comment-only text drawn subtly on bottom for Native PiP too!
    if (this._lastCommentText) {
      ctx.font = '600 18px system-ui, sans-serif';
      const tw = Math.min(W - 36, ctx.measureText(this._lastCommentText).width + 24);
      ctx.fillStyle = 'rgba(0,0,0,0.78)';
      ctx.fillRect(16, H - 44, tw, 30);
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'left';
      ctx.fillText(this._lastCommentText.slice(0, 62), 28, H - 23);
    }

    this._pipRaf = requestAnimationFrame(() => this._drawNativePipFrame());
  }

  setViewers(viewersArray) {
    this._viewers.clear();
    for (const v of viewersArray) this._viewers.set(v.peerId, v);
    if (this.spotlightPeerId && !this._viewers.has(this.spotlightPeerId)) {
      this.spotlightPeerId = null;
    }
    this._syncMiniBadge();
    if (this.mode === 'native-pip') this._syncHiddenVideos();
    else if (this.isOpen) this._renderTiles();
  }

  setSpeaking(peerId, speaking) {
    const v = this._viewers.get(peerId);
    if (!v) return;
    v.speaking = speaking;
    const refs = this._tileEls.get(peerId);
    if (refs?.tile) refs.tile.classList.toggle('speaking', speaking);
  }

  setDeafened(deafened) {
    this.deafened = Boolean(deafened);
    this._syncDeafenUI();
  }

  setAutoDuck(enabled) {
    this.autoDuck = Boolean(enabled);
    this._syncDuckUI();
  }

  setGuardStatus(level, label) {
    this.guardStatus = { level, label };
    this._syncGuardUI();
  }

  setStatsText(text) {
    this.statsText = text;
    this._syncStatsUI();
  }

  /**
   * Shows ONLY the comment text cleanly floating in the popup (and adds to popup chat history).
   */
  showComment(sender, text, isSelf = false) {
    const cleanText = String(text || '').trim();
    if (!cleanText) return;

    this._chatHistory.push({ sender, text: cleanText, isSelf });
    if (this._chatHistory.length > 60) this._chatHistory.shift();

    // Update Native PiP overlay text briefly
    if (!isSelf) {
      this._lastCommentText = cleanText;
      if (this._miniTimer) clearTimeout(this._miniTimer);
      this._miniTimer = setTimeout(() => {
        this._lastCommentText = '';
        if (this.win && !this.win.closed) {
          const mc = this.win.document.getElementById('miniComment');
          if (mc) mc.textContent = '';
        }
      }, 6500);
    }

    if (!this.win || this.win.closed) return;
    const doc = this.win.document;
    this._appendChatItem(sender, cleanText, isSelf);

    if (!isSelf) {
      // Show ONLY the text string as a clean floating subtitle inside the popup
      const overlay = doc.getElementById('commentOverlay');
      if (overlay) {
        const bubble = doc.createElement('div');
        bubble.className = 'comment-bubble';
        bubble.textContent = cleanText;
        overlay.appendChild(bubble);
        while (overlay.children.length > 3) overlay.firstChild.remove();
        setTimeout(() => bubble.classList.add('fading'), 5600);
        setTimeout(() => bubble.remove(), 6100);
      }

      const miniComment = doc.getElementById('miniComment');
      if (miniComment) miniComment.textContent = cleanText;

      if (!this.chatOpen || this.compact) {
        this.unreadCount++;
        this._syncMiniBadge();
        const btnChat = doc.getElementById('btnChat');
        if (btnChat && !this.chatOpen) btnChat.textContent = `Chat (${this.unreadCount})`;
      }
    }
  }

  /**
   * Transient toast for non-chat events (reactions, low-data request).
   */
  showToast(text) {
    this.showComment('Notice', text, false);
  }

  _appendChatItem(sender, text, isSelf) {
    if (!this.win || this.win.closed) return;
    const list = this.win.document.getElementById('chatList');
    if (!list) return;
    const row = this.win.document.createElement('div');
    row.className = `chat-item${isSelf ? ' self' : ''}`;
    const st = this.win.document.createElement('strong');
    st.textContent = isSelf ? 'You' : (sender || 'Friend');
    row.appendChild(st);
    row.appendChild(this.win.document.createTextNode(text));
    list.appendChild(row);
    list.scrollTop = list.scrollHeight;
  }

  _renderChatHistory() {
    if (!this.win || this.win.closed) return;
    const list = this.win.document.getElementById('chatList');
    if (!list) return;
    list.innerHTML = '';
    for (const m of this._chatHistory) this._appendChatItem(m.sender, m.text, m.isSelf);
  }

  _syncMiniBadge() {
    if (!this.win || this.win.closed) return;
    const badge = this.win.document.getElementById('miniBadge');
    if (!badge) return;
    if (this.unreadCount > 0 && this.compact) {
      badge.textContent = `${this.unreadCount} new`;
      badge.classList.add('unread');
    } else {
      badge.textContent = `${this._viewers.size} live`;
      badge.classList.remove('unread');
    }
  }

  _syncGuardUI() {
    if (!this.win || this.win.closed) return;
    const doc = this.win.document;
    const isWarn = this.guardStatus.level === 'warn';
    doc.getElementById('guardDot')?.classList.toggle('warn', isWarn);
    doc.getElementById('miniDot')?.classList.toggle('warn', isWarn);
    const lbl = doc.getElementById('guardLabel');
    if (lbl) {
      lbl.textContent = this.guardStatus.label;
      lbl.className = `guard-pill ${isWarn ? 'warn' : 'ok'}`;
    }
    doc.getElementById('warnStrip')?.classList.toggle('show', isWarn);
  }

  _syncDeafenUI() {
    if (!this.win || this.win.closed) return;
    const btn = this.win.document.getElementById('btnDeafen');
    if (btn) {
      btn.textContent = this.deafened ? 'Muted' : 'Audio';
      btn.classList.toggle('danger', this.deafened);
    }
    for (const refs of this._tileEls.values()) {
      if (refs.video) refs.video.muted = this.deafened;
    }
  }

  _syncDuckUI() {
    if (!this.win || this.win.closed) return;
    const btn = this.win.document.getElementById('btnDuck');
    if (btn) {
      btn.classList.toggle('ok-active', this.autoDuck);
      btn.textContent = this.autoDuck ? 'Duck' : 'No Duck';
    }
  }

  _syncStatsUI() {
    if (!this.win || this.win.closed) return;
    const el = this.win.document.getElementById('statsMini');
    if (el) el.textContent = this.statsText;
  }

  _renderTiles() {
    if (!this.win || this.win.closed) return;
    const doc = this.win.document;
    const grid = doc.getElementById('grid');
    if (!grid) return;

    const entries = Array.from(this._viewers.entries());
    const visible = this.spotlightPeerId && this._viewers.has(this.spotlightPeerId)
      ? [[this.spotlightPeerId, this._viewers.get(this.spotlightPeerId)]]
      : entries;

    grid.classList.toggle('spotlight', Boolean(this.spotlightPeerId));

    if (visible.length === 0) {
      this._tileEls.clear();
      grid.innerHTML = `
        <div class="empty">
          <strong>Lowkey Popup Ready</strong>
          <span>Friends' mics, cams &amp; comment text pop in right here.</span>
          <small>Share a Tab or App Window so viewers never see this popup.</small>
        </div>
      `;
      return;
    }

    const emptyEl = grid.querySelector('.empty');
    if (emptyEl) emptyEl.remove();

    const visibleIds = new Set(visible.map(([id]) => id));
    for (const [id, refs] of this._tileEls) {
      if (!visibleIds.has(id)) {
        refs.tile.remove();
        this._tileEls.delete(id);
      }
    }

    for (const [id, info] of visible) {
      let refs = this._tileEls.get(id);
      if (!refs) {
        const tile = doc.createElement('div');
        tile.className = 'tile';
        tile.innerHTML = `
          <video autoplay playsinline></video>
          <div class="avatar"><div class="avatar-circle"></div></div>
          <div class="tile-label">
            <span class="name-chip"></span>
            <span class="badge-chip" style="display:none">MIC OFF</span>
          </div>
        `;
        const video = tile.querySelector('video');
        const avatar = tile.querySelector('.avatar');
        const avatarCircle = tile.querySelector('.avatar-circle');
        const nameChip = tile.querySelector('.name-chip');
        const badgeChip = tile.querySelector('.badge-chip');

        tile.addEventListener('click', () => {
          this.spotlightPeerId = this.spotlightPeerId === id ? null : id;
          this._renderTiles();
        });

        grid.appendChild(tile);
        refs = { tile, video, avatar, avatarCircle, nameChip, badgeChip };
        this._tileEls.set(id, refs);
      }

      const initials = (info.name || 'F')
        .split(/\s+/)
        .map((s) => s[0])
        .join('')
        .slice(0, 2)
        .toUpperCase();

      refs.tile.classList.toggle('cam-off', !info.camOn);
      refs.tile.classList.toggle('speaking', Boolean(info.speaking));
      refs.avatar.style.display = info.camOn ? 'none' : 'flex';
      refs.avatarCircle.textContent = initials || 'F';
      refs.nameChip.textContent = info.name || 'Friend';
      refs.badgeChip.style.display = info.micOn === false ? 'inline-block' : 'none';
      refs.video.muted = this.deafened;

      if (refs.video.srcObject !== info.stream) {
        refs.video.srcObject = info.stream || null;
        if (info.stream) refs.video.play().catch(() => {});
      }
    }
  }

  close() {
    if (this._pipRaf) {
      cancelAnimationFrame(this._pipRaf);
      this._pipRaf = null;
    }
    if (this._miniTimer) clearTimeout(this._miniTimer);
    if (this.mode === 'native-pip' && document.pictureInPictureElement === this._pipVideo) {
      document.exitPictureInPicture().catch(() => {});
    }
    if (this.win && !this.win.closed) {
      try { this.win.close(); } catch {}
    }
    this.win = null;
    this.mode = null;
    this._tileEls.clear();
    this.onOpenStateChange(false, null);
  }
}
