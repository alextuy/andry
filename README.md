# ANDRUSHO — демо казино (Telegram Mini App)

Казино-мини-приложение для Telegram: общие столы, Telegram Stars, кейсы и несколько игр.

## Переменные окружения

Файл `.env` (в git не попадает):

```
BOT_TOKEN=          # вставьте токен от @BotFather
CRASH_SECRET=...    # уже сгенерирован
PORT=5000           # порт сервера (по умолчанию 3000)
APP_URL=            # публичный URL приложения (нужен для webhook)
```

| Переменная | Зачем |
|---|---|
| `BOT_TOKEN` | Бот, webhook, Stars-платежи |
| `CRASH_SECRET` | Общий seed для Crash / PVP / Contests |
| `APP_URL` | Публичный домен — используется при установке webhook |

### Как получить BOT_TOKEN
1. Откройте [@BotFather](https://t.me/BotFather) в Telegram
2. `/newbot` или выберите существующего бота → **API Token**
3. Вставьте токен в `.env` в строку `BOT_TOKEN=...`
4. После запуска откройте `https://ваш-домен/api/bot-setup` — установит webhook на `/api/bot`

```bash
npm install
npm start
```

## Игры и разделы

- **Краш** — общий раунд через WebSocket (`server.js`)
- **Мины**, **Кости**, **Плинко**, **Дорога подарков**
- **Конкурсы** и **PVP** (нужен KV-хранилище: Upstash Redis или аналог)
- **Кейсы / Апгрейд**, **Магазин**, **Лидеры**, **Профиль**
- Пополнение и вывод через **Telegram Stars**

## Структура

```
/index.html       — лендинг
/casino.html      — приложение (весь UI)
/images/          — лого и иконки
/server.js        — HTTP-сервер + WebSocket Crash
/api/
  crash.js        — детерминированный Crash + лента ставок
  pvp.js          — PVP-джекпот
  contests.js     — розыгрыши билетов
  payment.js      — баланс / Stars
  telegram-stars.js, bot.js, bot-setup.js — бот и платежи
/package.json
```

## Запуск

```bash
npm install
npm start
# http://localhost:3000  (или PORT=5000 npm start)
```

Раздаёт `index.html`, `casino.html`, `images/`. WebSocket Crash работает в одном процессе.

### nginx (self-host за прокси)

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

- Балансы в демо живут на клиенте — смотрите `api/payment.js`.
- Состояние WebSocket-комнаты в `server.js` — в памяти процесса (сброс при рестарте).
- Для продакшена с несколькими инстансами нужен внешний KV (Upstash Redis).
