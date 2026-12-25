/* VeilStream — Optional Zero-Dependency Node.js HTTP + WebSocket Signaling Server
 * Run: node server.js (default port 8080, override with PORT=3000 node server.js)
 * No `npm install` required! Implements minimal RFC 6455 WebSocket upgrade in pure Node.js.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 8080);
const ROOT = __dirname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
};

const rooms = new Map(); // roomCode -> Map<peerId, { socket, role, name }>

function encodeFrame(str) {
  const payload = Buffer.from(str, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function sendJson(socket, obj) {
  if (!socket || socket.destroyed) return;
  try {
    socket.write(encodeFrame(JSON.stringify(obj)));
  } catch {
    // ignore closed socket
  }
}

function removeClient(client) {
  if (!client || !client.room || !client.peerId) return;
  const room = rooms.get(client.room);
  if (!room) return;
  room.delete(client.peerId);
  for (const [, peer] of room) {
    sendJson(peer.socket, { type: 'peer-left', peerId: client.peerId, role: client.role });
  }
  if (room.size === 0) rooms.delete(client.room);
  client.room = null;
}

function handleMessage(client, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'join') {
    const roomCode = String(msg.room || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16);
    const peerId = String(msg.peerId || '').slice(0, 48);
    if (!roomCode || !peerId) return;

    client.room = roomCode;
    client.peerId = peerId;
    client.role = msg.role === 'host' ? 'host' : 'viewer';
    client.name = String(msg.name || 'Guest').slice(0, 32);

    if (!rooms.has(roomCode)) rooms.set(roomCode, new Map());
    const room = rooms.get(roomCode);
    room.set(peerId, client);

    // Notify host when viewer joins; notify viewer if host already exists
    let host = null;
    for (const [, p] of room) {
      if (p.role === 'host') host = p;
    }

    if (client.role === 'host') {
      for (const [id, p] of room) {
        if (id !== peerId) {
          sendJson(client.socket, { type: 'peer-joined', peerId: id, meta: { name: p.name } });
        }
      }
    } else if (host) {
      sendJson(client.socket, { type: 'room-state', hostPeerId: host.peerId, hostName: host.name });
      sendJson(host.socket, { type: 'peer-joined', peerId, meta: { name: client.name } });
    }
    return;
  }

  // Forward targeted signaling messages (signal, kicked, rejected, etc.)
  if (client.room && msg.to) {
    const room = rooms.get(client.room);
    if (!room) return;
    const target = room.get(msg.to);
    if (target) {
      sendJson(target.socket, { ...msg, from: client.peerId });
    }
  }
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    return;
  }
  const safePath = path.normalize(urlPath === '/' ? '/index.html' : urlPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(ROOT, safePath);
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');

  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  const client = { socket, room: null, peerId: null, role: null, name: null };
  let buf = Buffer.alloc(0);

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + len) return;

      const mask = masked ? buf.subarray(offset, offset + 4) : null;
      const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
      if (mask) {
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      buf = buf.subarray(offset + maskLen + len);

      if (opcode === 0x8) {
        socket.end();
        removeClient(client);
        return;
      }
      if (opcode === 0x9) {
        // ping -> pong
        socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
        continue;
      }
      if (opcode === 0x1) {
        handleMessage(client, payload.toString('utf8'));
      }
    }
  });

  socket.on('close', () => removeClient(client));
  socket.on('error', () => removeClient(client));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  VeilStream signaling server listening on http://localhost:${PORT}`);
  console.log(`  WebSocket endpoint: ws://localhost:${PORT}/ws\n`);
});
