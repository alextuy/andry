/**
 * ANDRUSHO — /api/pvp (Jackpot Wheel)
 * -------------------------------------------------------------
 * Several real players each stake an amount into a shared pot during a
 * betting window; everyone's slice of the wheel is proportional to their
 * stake; when the window closes, one entrant wins the whole pot (minus a
 * small rake), weighted fairly by how much they put in.
 *
 * Round timing (waiting → spinning → resolved) is fixed-length, so — just
 * like /api/crash — it's computed purely from wall-clock time, no storage
 * needed for that part. What genuinely needs Vercel KV is the list of who
 * actually joined this round, since that's real shared state between
 * different people.
 *
 * The winner is NOT written to storage — it's derived deterministically
 * from the (stable, no-longer-changing) entries list + a secret-seeded
 * hash of the round key. Every client computes the same winner from the
 * same entries, so there's no write-race and nothing to get out of sync.
 */

try { require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') }); } catch (e) {}

const WAIT_MS = 25000;   // betting window
const SPIN_MS = 6000;    // wheel spin animation window
const RESULT_MS = 4000;  // winner stays highlighted before the next round
const CYCLE_MS = WAIT_MS + SPIN_MS + RESULT_MS;
const RAKE = 0.05;
const SECRET = process.env.CRASH_SECRET || '5eb8d8dc1af3ed35bed2cdf42bf7b59c6fd76a171caf488bd81712259a1d3de0';

function hash01(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 1000000) / 1000000;
}

function getJackpotRound(now) {
  const roundId = Math.floor(now / CYCLE_MS);
  const t = now - roundId * CYCLE_MS;
  const roundKey = String(roundId);
  let phase, waitLeft = 0;
  if (t < WAIT_MS) { phase = 'waiting'; waitLeft = WAIT_MS - t; }
  else if (t < WAIT_MS + SPIN_MS) { phase = 'spinning'; }
  else { phase = 'resolved'; }
  return { roundId, roundKey, phase, waitLeft };
}

function pickWinner(entries, roundKey) {
  if (!entries.length) return null;
  const sorted = [...entries].sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
  const total = sorted.reduce((s, e) => s + e.amount, 0);
  const r = hash01(roundKey + ':winner:' + SECRET) * total;
  let acc = 0;
  for (const e of sorted) { acc += e.amount; if (r < acc) return e; }
  return sorted[sorted.length - 1];
}

/* ===================== Vercel KV (REST) ===================== */
const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const kvEnabled = !!(KV_URL && KV_TOKEN);

async function kvGet(key) {
  if (!kvEnabled) return null;
  try {
    const r = await fetch(`${KV_URL}/get/${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${KV_TOKEN}` } });
    const data = await r.json();
    return data.result ? JSON.parse(data.result) : null;
  } catch (e) { return null; }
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

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  if (!kvEnabled) {
    res.status(200).json({ kvEnabled: false });
    return;
  }

  const now = Date.now();
  const round = getJackpotRound(now);
  const entriesKey = 'andrusho:jackpot:entries:' + round.roundKey;

  if (req.method === 'GET') {
    const entries = (await kvGet(entriesKey)) || [];
    const pot = entries.reduce((s, e) => s + e.amount, 0);
    let winner = null;

    if (round.phase !== 'waiting' && entries.length) {
      winner = pickWinner(entries, round.roundKey);
      // Opportunistically record it for the history strip (idempotent — every
      // client computes the same winner, so concurrent writes are harmless).
      const historyMap = (await kvGet('andrusho:jackpot:history')) || {};
      if (!historyMap[round.roundKey]) {
        historyMap[round.roundKey] = {
          roundKey: round.roundKey,
          winnerId: winner.id, winnerName: winner.name, winnerPhoto: winner.photo,
          pot: Math.floor(pot * (1 - RAKE)),
          chance: Math.round((winner.amount / pot) * 100),
          at: now,
        };
        const keys = Object.keys(historyMap).sort((a, b) => Number(b) - Number(a)).slice(0, 15);
        const trimmed = {};
        keys.forEach((k) => { trimmed[k] = historyMap[k]; });
        await kvSet('andrusho:jackpot:history', trimmed);
      }
    }

    const historyMap = (await kvGet('andrusho:jackpot:history')) || {};
    const history = Object.values(historyMap).sort((a, b) => b.at - a.at).slice(0, 10);

    res.status(200).json({
      kvEnabled: true,
      phase: round.phase,
      waitLeft: round.waitLeft,
      roundKey: round.roundKey,
      entries,
      pot,
      winner: winner ? { id: winner.id, name: winner.name, photo: winner.photo, amount: winner.amount, chance: Math.round((winner.amount / pot) * 100), pot: Math.floor(pot * (1 - RAKE)) } : null,
      history,
    });
    return;
  }

  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    body = body || {};
    const { id, name, username, photo, amount } = body;
    if (!id) { res.status(400).json({ ok: false, reason: 'missing_id' }); return; }
    if (round.phase !== 'waiting') { res.status(200).json({ ok: false, reason: 'wrong_phase' }); return; }

    const amt = Math.max(1, Math.min(1000000, Math.floor(Number(amount) || 0)));
    const entries = (await kvGet(entriesKey)) || [];
    const existing = entries.find((e) => e.id === id);
    if (existing) {
      existing.amount += amt;
    } else {
      entries.push({ id, name: String(name || 'Гость').slice(0, 40), username: username || null, photo: photo || null, amount: amt, joinedAt: Date.now() });
    }
    await kvSet(entriesKey, entries, Math.ceil(CYCLE_MS / 1000) + 15);
    res.status(200).json({ ok: true, roundKey: round.roundKey });
    return;
  }

  res.status(405).json({ ok: false });
};
