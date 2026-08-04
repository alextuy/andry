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

/* ===================== TELEGRAM initData VERIFICATION ===================== */
/**
 * Validates Telegram Mini App initData using HMAC-SHA256.
 * Returns parsed user object on success, or null on failure.
 * Spec: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
function verifyTelegramInitData(initDataStr) {
  const BOT_TOKEN = process.env.BOT_TOKEN;
  if (!BOT_TOKEN) return null; // dev mode: no token → skip
  if (!initDataStr) return null;

  const params = new URLSearchParams(initDataStr);
  const receivedHash = params.get('hash');
  if (!receivedHash) return null;

  // Build data-check-string: sorted key=value pairs (excluding hash), joined with \n
  const entries = [];
  for (const [k, v] of params.entries()) {
    if (k !== 'hash') entries.push(`${k}=${v}`);
  }
  entries.sort();
  const dataCheckString = entries.join('\n');

  // secret_key = HMAC-SHA256("WebAppData", BOT_TOKEN)
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const expectedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  if (expectedHash !== receivedHash) return null;

  // Optionally check auth_date is not too old (15 min)
  const authDate = parseInt(params.get('auth_date') || '0', 10);
  if (authDate && Date.now() / 1000 - authDate > 900) return null;

  try {
    return JSON.parse(params.get('user') || 'null');
  } catch {
    return null;
  }
}

/* ===================== API HANDLERS (Vercel-compatible) ===================== */
const apiCrash    = require('./api/crash');
const apiPvp      = require('./api/pvp');
const apiContests = require('./api/contests');
const apiPayment  = require('./api/payment');

/** Parse URL query string into object */
function parseQuery(urlStr) {
  const idx = urlStr.indexOf('?');
  if (idx === -1) return {};
  return Object.fromEntries(new URLSearchParams(urlStr.slice(idx + 1)));
}

/** Read raw body as string */
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
    req.on('error', () => resolve(''));
  });
}

/** Wrap native req/res with a minimal Express-like interface */
async function wrapReqRes(req, res) {
  const rawBody = await readBody(req);
  let parsedBody = {};
  try { parsedBody = rawBody ? JSON.parse(rawBody) : {}; } catch (e) {}

  req.query = parseQuery(req.url || '');
  req.body  = parsedBody;

  let _status = 200;
  res.status = (code) => { _status = code; return res; };
  res.json = (obj) => {
    if (!res.headersSent) {
      res.writeHead(_status, { 'Content-Type': 'application/json; charset=utf-8' });
    }
    res.end(JSON.stringify(obj));
  };
  // some handlers call res.status(200).end() without body
  const _origEnd = res.end.bind(res);
  res.end = (...args) => {
    if (!res.headersSent) {
      res.writeHead(_status);
    }
    _origEnd(...args);
  };
}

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

/* ===================== STATIC FILE SERVER + API ROUTER ===================== */
const server = http.createServer(async (req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);

  // ---- Favicon (avoid 404 noise) ----
  if (urlPath === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  // ---- API routes ----
  if (urlPath.startsWith('/api/')) {
    await wrapReqRes(req, res);

    // ---- Payment routes: require Telegram initData or dev-mode bypass ----
    if (urlPath.startsWith('/api/payment')) {
      const BOT_TOKEN = process.env.BOT_TOKEN;
      const initDataStr = req.headers['x-telegram-init-data'] || req.body?.initData || '';

      if (BOT_TOKEN && req.method !== 'GET') {
        // Require Telegram auth only for state-modifying POST requests.
        // GET requests (balance, services, history) are read-only and allowed through.
        const tgUser = verifyTelegramInitData(initDataStr);
        if (!tgUser) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Unauthorized: invalid or missing Telegram initData' }));
          return;
        }
        // Override caller-supplied userId/chatId with server-verified values
        const verifiedId = String(tgUser.id);
        req.query.userId  = verifiedId;
        if (req.body && typeof req.body === 'object') {
          req.body.userId  = verifiedId;
          req.body.chatId  = verifiedId; // chatId == userId in a private chat
        }
      } else if (!BOT_TOKEN) {
        // Dev mode: no BOT_TOKEN configured — allow but log a warning
        console.warn('[payment] WARNING: BOT_TOKEN not set, skipping initData verification (dev mode)');
      }

      // Restrict CORS to same-origin only for payment endpoints
      const origin = req.headers.origin;
      if (origin) {
        // Only allow if the request comes from the same host (no cross-origin)
        const reqHost = req.headers.host;
        try {
          const originHost = new URL(origin).host;
          if (originHost !== reqHost) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Forbidden: cross-origin payment requests not allowed' }));
            return;
          }
        } catch {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Forbidden' }));
          return;
        }
      }
      res.setHeader('Cache-Control', 'no-store');
    }

    try {
      if (urlPath === '/api/crash')    return await apiCrash(req, res);
      if (urlPath === '/api/pvp')      return await apiPvp(req, res);
      if (urlPath === '/api/contests') return await apiContests(req, res);
      if (urlPath.startsWith('/api/payment')) return await apiPayment(req, res);
    } catch (e) {
      console.error('[api]', urlPath, e.message);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: e.message }));
      }
    }
    return;
  }

  // ---- Static files ----
  let staticPath = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = path.normalize(path.join(ROOT, staticPath));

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