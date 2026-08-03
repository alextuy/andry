---
name: Project Overview
description: ANDRUSHO Telegram Mini App casino — stack, entry points, run command
---

Single-file frontend (`casino.html`) + dual backend options:

1. **Vercel (serverless)** — `api/*` routes: Crash polling, PVP, Contests, Telegram Stars payments, bot webhook. Needs Vercel KV for multiplayer feeds.
2. **Self-host (Node)** — `server.js` serves static files + WebSocket Crash room for real-time multiplayer.

Run locally: `npm install && npm start` (PORT env, default 3000).

Games: Crash, Mines, Dice, Plinko, Gift Road, Contests, PVP, Cases/Upgrade, Shop, Leaders, Profile.
