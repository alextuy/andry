# ANDRUSHO — Demo Casino (Telegram Mini App)

Казино-мини-приложение для Telegram: Краш, Мины, Кости, Плинко, PVP, Конкурсы, Telegram Stars.

## Как запустить

```
npm install
npm start
# http://localhost:5000
```

Воркфлоу `Start application` запускает `node server.js` на порту 5000.

## Страницы

- `/` — лендинг (`index.html`)
- `/casino.html` — само приложение

## Структура

```
server.js        — HTTP-сервер + WebSocket Crash + маршрутизация /api/*
api/
  crash.js       — /api/crash  (детерминированный Crash)
  pvp.js         — /api/pvp    (PVP-джекпот)
  contests.js    — /api/contests (конкурсы)
  payment.js     — /api/payment  (баланс / Stars)
  telegram-stars.js, bot.js, bot-setup.js — бот и платежи
casino.html      — весь UI приложения
images/          — медиафайлы
```

## Переменные окружения

| Переменная     | Где            | Зачем                              |
|----------------|----------------|------------------------------------|
| `BOT_TOKEN`    | `.env` + Replit Secrets | Бот, webhook, Stars-платежи |
| `CRASH_SECRET` | `.env` + Replit Secrets | Seed для Crash / PVP / Contests |
| `PORT`         | Replit env (shared) | Порт сервера (5000)          |

KV (Vercel KV / Upstash) — опционально; без него PVP и конкурсы между игроками недоступны, Краш работает через WebSocket.

## User preferences

- Общаться на русском языке.
