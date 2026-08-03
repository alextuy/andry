/**
 * ANDRUSHO — /api/crash
 * -------------------------------------------------------------
 * Replaces the old WebSocket server for deployments where only Vercel
 * (serverless) is available. Vercel functions can't hold a persistent
 * connection or long-lived in-memory timer, so instead of "the server
 * runs a round loop and pushes updates", every request independently
 * COMPUTES what round is happening right now from wall-clock time alone.
 *
 * Round phase/multiplier/crash-point are a pure function of Date.now() +
 * a secret seed — every client polling this endpoint gets the exact same
 * answer at the same moment, with zero shared server state required.
 * That's what makes Crash actually work with no WebSocket and no database.
 *
 * The one thing that genuinely needs shared state is the live feed of
 * *other real players'* bets and the leaderboard. For that, this function
 * optionally uses Vercel KV (Settings → Storage → KV in your Vercel
 * project — it auto-injects KV_REST_API_URL / KV_REST_API_TOKEN, nothing
 * else to configure). Without KV attached, everything still works —
 * you just won't see other players' bets, only your own.
 */

try { require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') }); } catch (e) {}

const WAIT_MS = 5000;
const CRASHED_MS = 2200;
const MAX_RUN_MS = 9000;
const GROWTH_RATE = 0.00016;
const HOUSE_EDGE = 0.97;
const BUCKET_MS = 15 * 60 * 1000; // re-base the round counter every 15 min so lookup never has to scan far
const SECRET = process.env.CRASH_SECRET || '5eb8d8dc1af3ed35bed2cdf42bf7b59c6fd76a171caf488bd81712259a1d3de0';

function hash01(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000000) / 1000000;
}
function crashPointForRound(bucketStart, roundId) {
  const r = hash01(bucketStart + ':' + roundId + ':' + SECRET);
  const raw = HOUSE_EDGE / (1 - r);
  const cap = Math.exp(MAX_RUN_MS * GROWTH_RATE);
  return Math.max(1.0, Math.min(raw, cap));
}
function crashElapsedForRound(crashPoint) {
  return Math.min(MAX_RUN_MS, Math.log(crashPoint) / GROWTH_RATE);
}
function roundCycleLength(bucketStart, roundId) {
  const cp = crashPointForRound(bucketStart, roundId);
  return WAIT_MS + crashElapsedForRound(cp) + CRASHED_MS;
}

function getRoundState(now) {
  const bucketStart = Math.floor(now / BUCKET_MS) * BUCKET_MS;
  let t = now - bucketStart;
  let roundId = 0;
  while (roundId < 300) {
    const len = roundCycleLength(bucketStart, roundId);
    if (t < len) break;
    t -= len;
    roundId++;
  }
  const crashPoint = crashPointForRound(bucketStart, roundId);
  const crashElapsed = crashElapsedForRound(crashPoint);
  const roundKey = bucketStart + '_' + roundId;

  let phase, waitLeft = 0, multiplier = 1;
  if (t < WAIT_MS) {
    phase = 'waiting';
    waitLeft = WAIT_MS - t;
  } else if (t < WAIT_MS + crashElapsed) {
    phase = 'running';
    multiplier = Math.exp((t - WAIT_MS) * GROWTH_RATE);
  } else {
    phase = 'crashed';
    multiplier = crashPoint;
  }

  // Past crash points are just as deterministic as the current one — no storage needed.
  const history = [];
  for (let i = roundId - 1, n = 0; i >= 0 && n < 20; i--, n++) {
    history.push(crashPointForRound(bucketStart, i));
  }

  return { phase, waitLeft, multiplier, roundKey, crashPoint, history };
}

/* ===================== Optional Vercel KV (REST) ===================== */
const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const kvEnabled = !!(KV_URL && KV_TOKEN);

async function kvGet(key) {
  if (!kvEnabled) return null;
  try {
    const r = await fetch(`${KV_URL}/get/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${KV_TOKEN}` },
    });
    const data = await r.json();
    return data.result ? JSON.parse(data.result) : null;
  } catch (e) {
    return null;
  }
}
async function kvSet(key, value, ttlSeconds) {
  if (!kvEnabled) return;
  try {
    const body = encodeURIComponent(JSON.stringify(value));
    const url = ttlSeconds
      ? `${KV_URL}/set/${encodeURIComponent(key)}/${body}/EX/${ttlSeconds}`
      : `${KV_URL}/set/${encodeURIComponent(key)}/${body}`;
    await fetch(url, { headers: { Authorization: `Bearer ${KV_TOKEN}` } });
  } catch (e) {}
}

/* ===================== Handler ===================== */
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const now = Date.now();
  const round = getRoundState(now);

  if (req.method === 'GET') {
    const [bets, leadersMap] = await Promise.all([
      kvGet('andrusho:bets:' + round.roundKey),
      kvGet('andrusho:leaders'),
    ]);
    const leaderboard = Object.entries(leadersMap || {})
      .map(([id, p]) => ({ id, name: p.name, username: p.username, photo: p.photo, won: Math.round(p.won) }))
      .filter((p) => p.won > 0)
      .sort((a, b) => b.won - a.won)
      .slice(0, 10);

    res.status(200).json({
      phase: round.phase,
      waitLeft: round.waitLeft,
      multiplier: round.multiplier,
      roundKey: round.roundKey,
      crashPoint: round.phase === 'crashed' ? round.crashPoint : undefined,
      bets: bets || [],
      history: round.history,
      leaderboard,
      kvEnabled,
      online: (bets || []).length,
    });
    return;
  }

  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (e) { body = {}; }
    }
    body = body || {};
    const { action, id, name, username, photo, amount, currency } = body;

    if (!kvEnabled) {
      res.status(200).json({ ok: false, reason: 'kv_not_configured' });
      return;
    }
    if (!id) { res.status(400).json({ ok: false, reason: 'missing_id' }); return; }

    if (action === 'bet') {
      if (round.phase !== 'waiting') { res.status(200).json({ ok: false, reason: 'wrong_phase' }); return; }
      const bets = (await kvGet('andrusho:bets:' + round.roundKey)) || [];
      if (bets.find((b) => b.id === id)) { res.status(200).json({ ok: false, reason: 'already_bet' }); return; }
      const amt = Math.max(1, Math.min(1000000, Math.floor(Number(amount) || 0)));
      bets.push({
        id, name: String(name || 'Гость').slice(0, 40),
        username: username || null, photo: photo || null,
        amount: amt, currency: currency === 'gram' ? 'gram' : 'stars',
        cashedOut: false, cashMult: 0,
      });
      await kvSet('andrusho:bets:' + round.roundKey, bets, 60);
      res.status(200).json({ ok: true });
      return;
    }

    if (action === 'cancel_bet') {
      if (round.phase !== 'waiting') { res.status(200).json({ ok: false, reason: 'wrong_phase' }); return; }
      const bets = (await kvGet('andrusho:bets:' + round.roundKey)) || [];
      const next = bets.filter((b) => b.id !== id);
      await kvSet('andrusho:bets:' + round.roundKey, next, 60);
      res.status(200).json({ ok: true });
      return;
    }

    if (action === 'cashout') {
      if (round.phase !== 'running') { res.status(200).json({ ok: false, reason: 'wrong_phase' }); return; }
      const bets = (await kvGet('andrusho:bets:' + round.roundKey)) || [];
      const bet = bets.find((b) => b.id === id);
      if (!bet || bet.cashedOut) { res.status(200).json({ ok: false, reason: 'no_bet' }); return; }
      bet.cashedOut = true;
      bet.cashMult = round.multiplier;
      await kvSet('andrusho:bets:' + round.roundKey, bets, 60);

      const leaders = (await kvGet('andrusho:leaders')) || {};
      const prevWon = (leaders[id] && leaders[id].won) || 0;
      leaders[id] = { name: bet.name, username: bet.username, photo: bet.photo, won: prevWon + bet.amount * round.multiplier };
      await kvSet('andrusho:leaders', leaders);

      res.status(200).json({ ok: true, mult: round.multiplier });
      return;
    }

    res.status(400).json({ ok: false, reason: 'unknown_action' });
    return;
  }

  res.status(405).json({ ok: false });
};
