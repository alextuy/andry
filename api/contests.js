/**
 * ANDRUSHO — /api/contests
 * -------------------------------------------------------------
 * Demo-balance raffles. Same trick as /api/pvp: round phase/timing is a
 * pure function of wall-clock time (no storage needed for that), and the
 * winner is derived deterministically from the (frozen once entry closes)
 * ticket list + a secret-seeded hash — so every client computes the same
 * winner from the same data, no write-race, nothing to get out of sync.
 *
 * Several contest "types" run independently and in parallel (different
 * ticket price / cycle length), each addressed by ?type=quick|standard|vip.
 * All currency is the app's demo STARS balance — no real payments involved.
 */

try { require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') }); } catch (e) {}

const RAKE = 0.05;
const SECRET = process.env.CRASH_SECRET || '5eb8d8dc1af3ed35bed2cdf42bf7b59c6fd76a171caf488bd81712259a1d3de0';

const CONTEST_TYPES = {
  quick:   { id: 'quick',   name: 'Быстрый',  ticketPrice: 20,  waitMs: 40_000,  spinMs: 4000, resultMs: 6000 },
  standard:{ id: 'standard',name: 'Обычный',  ticketPrice: 50,  waitMs: 150_000, spinMs: 5000, resultMs: 8000 },
  vip:     { id: 'vip',     name: 'VIP',      ticketPrice: 200, waitMs: 540_000, spinMs: 6000, resultMs: 10000 },
};

function hash01(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 1000000) / 1000000;
}

function getContestRound(cfg, now) {
  const cycleMs = cfg.waitMs + cfg.spinMs + cfg.resultMs;
  const roundId = Math.floor(now / cycleMs);
  const t = now - roundId * cycleMs;
  const roundKey = cfg.id + '_' + roundId;
  let phase, waitLeft = 0;
  if (t < cfg.waitMs) { phase = 'waiting'; waitLeft = cfg.waitMs - t; }
  else if (t < cfg.waitMs + cfg.spinMs) { phase = 'spinning'; }
  else { phase = 'resolved'; }
  return { roundId, roundKey, phase, waitLeft, cycleMs };
}

function pickWinner(tickets, roundKey) {
  // tickets: array of {id,name,photo,qty} — one entry per buyer, qty = ticket count
  if (!tickets.length) return null;
  const sorted = [...tickets].sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
  const total = sorted.reduce((s, e) => s + e.qty, 0);
  const r = hash01(roundKey + ':winner:' + SECRET) * total;
  let acc = 0;
  for (const e of sorted) { acc += e.qty; if (r < acc) return e; }
  return sorted[sorted.length - 1];
}

/* ===================== KV-хранилище (REST) ===================== */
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

  const typeParam = (req.query && req.query.type) || (req.body && req.body.type) || 'quick';
  const cfg = CONTEST_TYPES[typeParam] || CONTEST_TYPES.quick;

  if (!kvEnabled) {
    res.status(200).json({ kvEnabled: false, types: Object.values(CONTEST_TYPES).map(c => ({ id: c.id, name: c.name, ticketPrice: c.ticketPrice })) });
    return;
  }

  const now = Date.now();
  const round = getContestRound(cfg, now);
  const ticketsKey = 'andrusho:contest:tickets:' + round.roundKey;

  if (req.method === 'GET') {
    const tickets = (await kvGet(ticketsKey)) || [];
    const totalTickets = tickets.reduce((s, e) => s + e.qty, 0);
    const pot = Math.floor(totalTickets * cfg.ticketPrice * (1 - RAKE));
    let winner = null;

    if (round.phase !== 'waiting' && tickets.length) {
      const w = pickWinner(tickets, round.roundKey);
      winner = { id: w.id, name: w.name, photo: w.photo, qty: w.qty, chance: Math.round((w.qty / totalTickets) * 100), pot };

      const historyMap = (await kvGet('andrusho:contest:history:' + cfg.id)) || {};
      if (!historyMap[round.roundKey]) {
        historyMap[round.roundKey] = { roundKey: round.roundKey, winnerName: w.name, winnerPhoto: w.photo, pot, chance: winner.chance, at: now };
        const keys = Object.keys(historyMap).sort((a, b) => Number(b.split('_')[1]) - Number(a.split('_')[1])).slice(0, 10);
        const trimmed = {}; keys.forEach(k => { trimmed[k] = historyMap[k]; });
        await kvSet('andrusho:contest:history:' + cfg.id, trimmed);
      }
    }

    const historyMap = (await kvGet('andrusho:contest:history:' + cfg.id)) || {};
    const history = Object.values(historyMap).sort((a, b) => b.at - a.at).slice(0, 8);

    res.status(200).json({
      kvEnabled: true,
      type: cfg.id, name: cfg.name, ticketPrice: cfg.ticketPrice,
      phase: round.phase, waitLeft: round.waitLeft, roundKey: round.roundKey,
      tickets, totalTickets, pot, winner, history,
      types: Object.values(CONTEST_TYPES).map(c => ({ id: c.id, name: c.name, ticketPrice: c.ticketPrice })),
    });
    return;
  }

  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    body = body || {};
    const { id, name, photo, qty } = body;
    if (!id) { res.status(400).json({ ok: false, reason: 'missing_id' }); return; }
    if (round.phase !== 'waiting') { res.status(200).json({ ok: false, reason: 'wrong_phase' }); return; }

    const q = Math.max(1, Math.min(1000, Math.floor(Number(qty) || 1)));
    const tickets = (await kvGet(ticketsKey)) || [];
    const existing = tickets.find(t => t.id === id);
    if (existing) { existing.qty += q; }
    else { tickets.push({ id, name: String(name || 'Гость').slice(0, 40), photo: photo || null, qty: q, joinedAt: Date.now() }); }

    await kvSet(ticketsKey, tickets, Math.ceil(round.cycleMs / 1000) + 20);
    res.status(200).json({ ok: true, roundKey: round.roundKey, ticketPrice: cfg.ticketPrice, totalCost: q * cfg.ticketPrice });
    return;
  }

  res.status(405).json({ ok: false });
};
