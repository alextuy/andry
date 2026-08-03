# ANDRUSHO — демо казино (Telegram Mini App)

Казино-мини-приложение для Telegram: общие столы, Telegram Stars, кейсы и несколько игр.


## Переменные окружения

Файл `.env` (уже в проекте, в git не попадает):

```
BOT_TOKEN=          # вставьте токен от @BotFather
CRASH_SECRET=...    # уже сгенерирован
```

| Переменная | Где | Зачем |
|---|---|---|
| `BOT_TOKEN` | `.env` + Vercel Env | Бот, webhook, Stars-платежи |
| `CRASH_SECRET` | `.env` + Vercel Env | Общий seed для Crash / PVP / Contests |
| KV | Vercel Storage → KV | Общие ставки, лидерборд, PVP, конкурсы |

### Как получить BOT_TOKEN
1. Откройте [@BotFather](https://t.me/BotFather) в Telegram
2. `/newbot` или выберите существующего бота → **API Token**
3. Вставьте токен в `.env` в строку `BOT_TOKEN=...`
4. На Vercel: **Settings → Environment Variables** → те же `BOT_TOKEN` и `CRASH_SECRET`
5. После деплоя один раз откройте `https://ваш-домен/api/bot-setup`

Локально после правки `.env`:
```bash
npm install
npm start
```

## Игры и разделы

- **Краш** — общий раунд (на Vercel — polling `/api/crash`, локально — WebSocket в `server.js`)
- **Мины**, **Кости**, **Плинко**, **Дорога подарков**
- **Конкурсы** и **PVP** (нужна Vercel KV)
- **Кейсы / Апгрейд**, **Магазин**, **Лидеры**, **Профиль**
- Пополнение и вывод через **Telegram Stars**

## Структура

```
/index.html       — лендинг
/casino.html      — приложение (весь UI)
/images/          — лого и иконки
/server.js        — локальный сервер + WebSocket Crash
/api/             — Vercel serverless:
  crash.js        — детерминированный Crash + лента ставок (KV)
  pvp.js          — PVP-джекпот
  contests.js     — розыгрыши билетов
  payment.js      — баланс / Stars
  telegram-stars.js, bot.js, bot-setup.js — бот и платежи
/package.json
/vercel.json
```

## Локальный запуск

```bash
npm install
npm start
# http://localhost:3000  (или PORT=5000 npm start)
```

Раздаёт `index.html`, `casino.html`, `images/`. WebSocket Crash работает в одном процессе.

## Деплой на Vercel

1. Залить проект в Vercel (Root = папка с `vercel.json`).
2. Environment variables:
   - `BOT_TOKEN` — токен бота
   - `CRASH_SECRET` — секрет для детерминированных раундов
   - KV: подключить **Storage → KV** (подставятся `KV_REST_API_URL` / `KV_REST_API_TOKEN`)
3. Один раз открыть `/api/bot-setup` — установит webhook на `/api/bot`.
4. В BotFather указать Web App URL на ваш домен.

Без KV Crash/игры работают, но общие ставки, PVP и конкурсы между игроками недоступны.

### nginx (если self-host за прокси)

```nginx
location / {
    proxy_pass http://localhost:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
}
```

## Важно

- Балансы в демо могут жить в KV / на клиенте — смотрите `api/payment.js`.
- Состояние WebSocket-комнаты в `server.js` — в памяти процесса (сброс при рестарте).
- Для продакшена с несколькими инстансами используйте Vercel + KV.
