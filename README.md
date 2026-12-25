# VeilStream

**Low-bandwidth, high-quality WebRTC screen + audio sharing with an invisible "Stealth" floating viewer popup.**

---

## Quick Start (Windows — Zero Installs Required!)

Browsers require `http://localhost` or `https://` for screen sharing (`getDisplayMedia`) and Always-On-Top Document Picture-in-Picture.

Right-click `start.ps1` → **Run with PowerShell** (or run from PowerShell):

```powershell
cd C:\Users\mukun\.gemini\antigravity\scratch\veilstream
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

It opens `http://localhost:8080/` immediately — no Node.js, Python, or `npm install` needed!

### Test Instantly in 2 Tabs (Offline!)
1. Click the **Internet Room** pill in the top bar → switch transport to **Local Tabs Demo**.
2. Tab 1: Click **Start Hosting Room**, share a **Browser Tab** or **App Window**, and click **Open Stealth Popup**.
3. Tab 2: Open `http://localhost:8080/`, enter the same room code, pick **+ Cam & Mic**, and click **Join Stream**.

### Stream With Friends Over the Internet
- Deploy this static folder free to **GitHub Pages**, **Netlify**, **Vercel**, or **Cloudflare Pages** (zero build step!).
- Keep the default **Internet Room (PeerJS Cloud)** transport selected.
- Share your room code or **Copy Invite Link** (`https://your-site/?room=ABCD-1234`).
- Optional: Run `node server.js` (zero dependencies!) on Render/Railway/VPS and switch transport to **Self-Hosted WebSocket** for 100% private signaling.

---

## Bandwidth & Quality Guide

| Preset | Resolution / FPS | Target Bitrate | Est. Data / Hour | Best For |
|---|---|---|---|---|
| **Ultra Saver** | 480p @ 15 fps | 350 kbps | ~150 MB/hr | Weak hotspot / low data |
| **Crisp Text** | 1080p @ 12 fps | 900 kbps | ~385 MB/hr | Coding, slides, docs, web |
| **Balanced** | 720p @ 30 fps | 1.4 Mbps | ~600 MB/hr | Everyday apps & watch parties |
| **Smooth HD** | 1080p @ 60 fps | 3.5 Mbps | ~1.5 GB/hr | High-motion demos & gameplay |

Plus:
- **AV1 → VP9 → H.264** codec prioritization for maximum sharpness per kilobit.
- **Opus DTX** (Discontinuous Transmission) saves audio data during silence.
- **Auto-ABR** detects packet loss/RTT spikes and gently lowers bitrate & resolution before freezing.

---

## How the Invisible "Stealth" Viewer Popup Works

| Share Source | Popup Visibility to Viewers |
|---|---|
| **Browser Tab** | **100% Invisible** — only the tab pixels are captured |
| **Specific App Window** | **100% Invisible** — the popup is a separate OS window |
| **Entire Screen (2 Monitors)** | **100% Invisible** when placed on your 2nd monitor |
| **Entire Screen (1 Monitor)** | Visible to browsers (OS captures every pixel on that monitor) |

### Want invisibility even when sharing *Entire Screen* on 1 monitor?
Browsers cannot exclude a DOM/popup window from OS-level full-screen capture, but **Electron** can using Windows `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`:

```js
// In an Electron wrapper main.js for the popup window:
popupWindow.setContentProtection(true);
popupWindow.setAlwaysOnTop(true, 'screen-saver');
```

Everything else inside VeilStream works identically inside that window!

---

## Files

- `index.html` — Landing, Host Broadcast Studio, Viewer Stage & Modals
- `styles.css` — Dark Broadcast Studio UI design system
- `js/config.js` — Quality/audio presets, codec preferences & storage helpers
- `js/signaling.js` — Unified transport layer (`peerjs`, `broadcast`, `ws`, `manual`)
- `js/media.js` — Screen+audio capture, Web Audio mixer, Opus SDP tuning, Auto-ABR & voice detection
- `js/popup.js` — Always-On-Top Document PiP + Detached Window + Native Video PiP fallback
- `js/app.js` — WebRTC peer mesh, DataChannel chat/reactions, telemetry sparkline & controls
- `server.js` — Optional zero-dependency Node.js HTTP + RFC 6455 WebSocket signaling server
- `start.ps1` — Zero-install Windows local HTTP launcher
