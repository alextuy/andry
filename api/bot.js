/**
 * ANDRUSHO — Telegram Bot Webhook (полная версия)
 * -------------------------------------------------------------
 * Обрабатывает:
 * - /start — регистрация
 * - /balance — показать баланс
 * - /topup — пополнить через Stars
 * - pre_checkout_query — проверка платежа
 * - successful_payment — успешный платёж
 * - callback_query — кнопки
 */

try { require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') }); } catch (e) {}

const { BOT_TOKEN } = process.env;
const TELEGRAM_API = `https://api.telegram.org/bot${BOT_TOKEN}`;

// KV helpers
async function kvGet(key) {
  const { KV_URL, KV_TOKEN } = process.env;
  if (!KV_URL || !KV_TOKEN) return null;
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
  const { KV_URL, KV_TOKEN } = process.env;
  if (!KV_URL || !KV_TOKEN) return;
  try {
    const body = encodeURIComponent(JSON.stringify(value));
    const url = ttlSeconds
      ? `${KV_URL}/set/${encodeURIComponent(key)}/${body}/EX/${ttlSeconds}`
      : `${KV_URL}/set/${encodeURIComponent(key)}/${body}`;
    await fetch(url, { headers: { Authorization: `Bearer ${KV_TOKEN}` } });
  } catch (e) {}
}

// Отправить сообщение
async function sendMessage(chatId, text, keyboard = null) {
  const payload = {
    chat_id: chatId,
    text: text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };
  if (keyboard) {
    payload.reply_markup = JSON.stringify(keyboard);
  }
  const res = await fetch(`${TELEGRAM_API}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return res.json();
}

// Ответить на callback
async function answerCallback(callbackId, text, alert = false) {
  await fetch(`${TELEGRAM_API}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      callback_query_id: callbackId,
      text,
      show_alert: alert,
    }),
  });
}

// Получить баланс пользователя
async function getUserBalance(userId) {
  const balanceKey = `andrusho:balance:${userId}`;
  const balance = await kvGet(balanceKey);
  return balance || { stars: 0, spent: 0, earned: 0 };
}

// ============================================================
// ОСНОВНОЙ ОБРАБОТЧИК
// ============================================================
module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false });
  }

  const body = req.body;
  console.log("[bot] Webhook received:", JSON.stringify(body).slice(0, 300));

  // ========== /start ==========
  if (body.message && body.message.text === "/start") {
    const chatId = body.message.chat.id;
    const userId = String(body.message.from.id);
    const firstName = body.message.from.first_name || "Игрок";

    const balance = await getUserBalance(userId);
    await kvSet(`andrusho:balance:${userId}`, balance, 86400);

    await sendMessage(
      chatId,
      `👋 Привет, <b>${firstName}</b>!\n\n` +
        `Добро пожаловать в <b>ANDRUSHO</b> — казино с Telegram Stars!\n\n` +
        `💰 Твой баланс: <b>${balance.stars}</b> ⭐\n\n` +
        `🎮 <a href="https://${process.env.VERCEL_URL || "andrusho.vercel.app"}">Открыть мини-приложение</a>\n` +
        `💳 Пополнить: /topup\n` +
        `📊 Баланс: /balance`,
    );
    return res.status(200).json({ ok: true });
  }

  // ========== /balance ==========
  if (body.message && body.message.text === "/balance") {
    const chatId = body.message.chat.id;
    const userId = String(body.message.from.id);
    const balance = await getUserBalance(userId);

    await sendMessage(
      chatId,
      `📊 <b>Твой баланс</b>\n\n` +
        `⭐ STARS: <b>${balance.stars}</b>\n` +
        `📈 Всего заработано: <b>${balance.earned || 0}</b>\n` +
        `📉 Всего потрачено: <b>${balance.spent || 0}</b>`,
    );
    return res.status(200).json({ ok: true });
  }

  // ========== /topup ==========
  if (body.message && body.message.text === "/topup") {
    const chatId = body.message.chat.id;
    const keyboard = {
      inline_keyboard: [
        [{ text: "1 ⭐", callback_data: "topup_1" }],
        [{ text: "5 ⭐", callback_data: "topup_5" }],
        [{ text: "10 ⭐", callback_data: "topup_10" }],
        [{ text: "25 ⭐", callback_data: "topup_25" }],
        [{ text: "50 ⭐", callback_data: "topup_50" }],
        [{ text: "100 ⭐", callback_data: "topup_100" }],
      ],
    };
    await sendMessage(
      chatId,
      `💳 <b>Пополнение через Telegram Stars</b>\n\nВыбери сумму:`,
      keyboard,
    );
    return res.status(200).json({ ok: true });
  }

  // ========== CALLBACK_QUERY ==========
  if (body.callback_query) {
    const callback = body.callback_query;
    const callbackId = callback.id;
    const userId = String(callback.from.id);
    const chatId = callback.message.chat.id;
    const data = callback.data;

    if (data.startsWith("topup_")) {
      const amount = parseInt(data.replace("topup_", ""));
      if (isNaN(amount) || amount < 1) {
        await answerCallback(callbackId, "❌ Некорректная сумма", true);
        return res.status(200).json({ ok: true });
      }

      const { createStarsInvoice } = require("./telegram-stars");
      try {
        const result = await createStarsInvoice(
          chatId,
          `topup_${userId}_${Date.now()}`,
          amount,
          `Покупка ${amount} ⭐`,
          `Покупка ${amount} Telegram Stars`,
        );
        await answerCallback(callbackId, "💳 Оплата открыта!", false);
        return res.status(200).json({ ok: true });
      } catch (e) {
        await answerCallback(callbackId, "❌ Ошибка: " + e.message, true);
        return res.status(200).json({ ok: true });
      }
    }

    return res.status(200).json({ ok: true });
  }

  // ========== PRE_CHECKOUT_QUERY ==========
  if (body.pre_checkout_query) {
    const query = body.pre_checkout_query;
    const userId = String(query.from.id);

    const balance = await getUserBalance(userId);
    await kvSet(`andrusho:balance:${userId}`, balance, 86400);

    const { answerPreCheckoutQuery } = require("./telegram-stars");
    await answerPreCheckoutQuery(query.id, true);

    return res.status(200).json({ ok: true });
  }

  // ========== SUCCESSFUL_PAYMENT ==========
  if (body.message && body.message.successful_payment) {
    const payment = body.message.successful_payment;
    const userId = String(body.message.from.id);
    const chatId = body.message.chat.id;

    const { handleSuccessfulPayment } = require("./telegram-stars");
    const result = await handleSuccessfulPayment({
      from: { id: userId },
      total_amount: payment.total_amount,
      invoice_payload: payment.invoice_payload,
    });

    const amount = payment.total_amount;

    await sendMessage(
      chatId,
      `✅ <b>Пополнение успешно!</b>\n\n` +
        `⭐ Получено: <b>${amount}</b>\n\n` +
        `🎮 <a href="https://${process.env.VERCEL_URL || "andrusho.vercel.app"}">Играть в мини-приложении</a>`,
    );

    return res.status(200).json({ ok: true });
  }

  return res.status(200).json({ ok: true });
};
