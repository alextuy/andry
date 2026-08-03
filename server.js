require('dotenv').config();

/**
 * ANDRUSHO — demo casino server
 * -------------------------------------------------------------
 * - Serves the static mini app (index.html, casino.html, /images).
 * - Runs a single authoritative "Crash" room over WebSocket, so every
 *   person who has the app open at the same time sees the SAME round,
 *   the SAME countdown, and each other's REAL bets in the live feed —
 *   no fake/random bot players.
 * - Player identity comes from the client (Telegram WebApp profile,
 *   or "Гость" if opened outside Telegram) — the server never invents
 *   players, it only relays what real connected clients send.
 * - Currency balances stay client-side (demo-only, no real payments).
 *   The server only needs bet/cashout events to keep the shared feed
 *   and leaderboard in sync.
 *
 * Run:
 *   npm install
 *   npm start
 *   (serves on http://localhost:3000 by default, or $PORT)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

/* ===================== STATIC FILE SERVER ===================== */
const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.normalize(path.join(ROOT, urlPath));

  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

/* ===================== CRASH ROOM (single shared table) ===================== */
const GROWTH_RATE = 0.00016; // must match the client-side formula exactly
const WAIT_MS = 5000;
const POST_CRASH_MS = 2600;
const HOUSE_EDGE = 0.97;

const room = {
  phase: 'waiting', // 'waiting' | 'running' | 'crashed'
  waitUntil: 0,
  roundStart: 0,
  crashPoint: 0,
  roundId: 0,
  bets: new Map(), // playerId -> bet
};

const HISTORY_MAX = 20;
const history = []; // past crash points, newest first — shared across all clients

const clients = new Map(); // ws -> { id, name, username, photo }
const players = new Map(); // playerId -> { name, username, photo, wagered, won } (persists across reconnects, in-memory)

function genCrashPoint() {
  const r = Math.random();
  const raw = HOUSE_EDGE / (1 - r);
  return Math.max(1.0, Math.min(raw, 120));
}

function currentMultiplier() {
  if (room.phase !== 'running') return 1;
  return Math.exp((Date.now() - room.roundStart) * GROWTH_RATE);
}

function broadcast(obj) {
  const msg = JSON.stringify(obj);
  for (const ws of clients.keys()) {
    if (ws.readyState === 1) ws.send(msg);
  }
}

function topLeaderboard(n = 10) {
  return Array.from(players.entries())
    .map(([id, p]) => ({ id, name: p.name, username: p.username, photo: p.photo, won: Math.round(p.won) }))
    .filter((p) => p.won > 0)
    .sort((a, b) => b.won - a.won)
    .slice(0, n);
}

function broadcastLeaderboard() {
  broadcast({ type: 'leaderboard', top: topLeaderboard() });
}

let crashCheckTimer = null;

function startWaiting() {
  room.phase = 'waiting';
  room.waitUntil = Date.now() + WAIT_MS;
  room.crashPoint = genCrashPoint();
  room.roundId += 1;
  room.bets.clear();
  broadcast({ type: 'round_waiting', waitUntil: room.waitUntil, roundId: room.roundId });
  setTimeout(startRunning, WAIT_MS);
}

function startRunning() {
  room.phase = 'running';
  room.roundStart = Date.now();
  broadcast({ type: 'round_running', roundStart: room.roundStart });
  scheduleCrashCheck();
}

function scheduleCrashCheck() {
  clearTimeout(crashCheckTimer);
  const tick = () => {
    if (room.phase !== 'running') return;
    if (currentMultiplier() >= room.crashPoint) {
      doCrash();
      return;
    }
    crashCheckTimer = setTimeout(tick, 60);
  };
  tick();
}

function doCrash() {
  room.phase = 'crashed';
  history.unshift(room.crashPoint);
  if (history.length > HISTORY_MAX) history.length = HISTORY_MAX;
  broadcast({ type: 'round_crashed', crashPoint: room.crashPoint, history });
  setTimeout(startWaiting, POST_CRASH_MS);
}

startWaiting();

/* ===================== TICK BROADCAST (smooth multiplier sync) ===================== */
const TICK_MS = 120;
setInterval(() => {
  if (room.phase === 'crashed') return; // pause ticking during the brief crash flash, matches round_crashed event
  const payload = { type: 'tick', phase: room.phase, roundId: room.roundId };
  if (room.phase === 'waiting') {
    payload.waitLeft = Math.max(0, room.waitUntil - Date.now());
    payload.multiplier = 1;
  } else {
    payload.multiplier = currentMultiplier();
  }
  broadcast(payload);
}, TICK_MS);

/* ===================== WEBSOCKET HANDLING ===================== */
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  const id = crypto.randomUUID();
  clients.set(ws, { id, name: 'Гость', username: null, photo: null });

  ws.send(
    JSON.stringify({
      type: 'init',
      phase: room.phase,
      waitUntil: room.waitUntil,
      roundStart: room.roundStart,
      roundId: room.roundId,
      crashPoint: room.phase === 'crashed' ? room.crashPoint : undefined,
      bets: Array.from(room.bets.entries()).map(([pid, b]) => ({ id: pid, ...b })),
      online: clients.size,
      leaderboard: topLeaderboard(),
      history: history,
    })
  );
  broadcast({ type: 'presence', online: clients.size });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (e) {
      return;
    }
    const info = clients.get(ws);
    if (!info) return;

    if (msg.type === 'hello') {
      info.name = String(msg.name || 'Гость').slice(0, 40);
      info.username = msg.username ? String(msg.username).slice(0, 40) : null;
      info.photo = msg.photo ? String(msg.photo).slice(0, 500) : null;
      if (!players.has(info.id)) {
        players.set(info.id, { name: info.name, username: info.username, photo: info.photo, wagered: 0, won: 0 });
      } else {
        const p = players.get(info.id);
        p.name = info.name; p.username = info.username; p.photo = info.photo;
      }
    } else if (msg.type === 'bet') {
      if (room.phase !== 'waiting') return;
      if (room.bets.has(info.id)) return;
      const amount = Math.max(1, Math.min(1000000, Math.floor(Number(msg.amount) || 0)));
      const currency = msg.currency === 'gram' ? 'gram' : 'stars';
      const bet = {
        name: info.name,
        username: info.username,
        photo: info.photo,
        amount,
        currency,
        cashedOut: false,
        cashMult: 0,
      };
      room.bets.set(info.id, bet);
      const p = players.get(info.id);
      if (p) p.wagered += amount;
      broadcast({ type: 'bet', id: info.id, ...bet });
    } else if (msg.type === 'cancel_bet') {
      if (room.phase !== 'waiting') return;
      const bet = room.bets.get(info.id);
      if (!bet) return;
      room.bets.delete(info.id);
      const p = players.get(info.id);
      if (p) p.wagered = Math.max(0, p.wagered - bet.amount);
      broadcast({ type: 'bet_cancel', id: info.id });
    } else if (msg.type === 'cashout') {
      if (room.phase !== 'running') return;
      const bet = room.bets.get(info.id);
      if (!bet || bet.cashedOut) return;
      const m = currentMultiplier();
      if (m < room.crashPoint) {
        bet.cashedOut = true;
        bet.cashMult = m;
        const p = players.get(info.id);
        if (p) p.won += bet.amount * m;
        broadcast({ type: 'cashout', id: info.id, mult: m });
        broadcastLeaderboard();
      }
    }
  });

  ws.on('close', () => {
    clients.delete(ws);
    broadcast({ type: 'presence', online: clients.size });
  });

  ws.on('error', () => {});
});

server.listen(PORT, () => {
  console.log(`ANDRUSHO server running → http://localhost:${PORT}`);
});