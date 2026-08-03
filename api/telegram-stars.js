/**
 * ANDRUSHO — Telegram Stars API
 * -------------------------------------------------------------
 * Единственная валюта: ⭐ (Telegram Stars)
 */

try { require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') }); } catch (e) {}

const { BOT_TOKEN } = process.env;
const TELEGRAM_API = `https://api.telegram.org/bot${BOT_TOKEN}`;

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

// 💰 Создать инвойс для покупки ⭐
async function createStarsInvoice(chatId, payload, amount, title, description) {
  const body = {
    chat_id: chatId,
    title: title || `Покупка ${amount} ⭐`,
    description:
      description || `Покупка ${amount} Telegram Stars для игры в ANDRUSHO`,
    payload: payload || `topup_${Date.now()}`,
    provider_token: "", // Для Stars не нужен
    currency: "XTR", // XTR = Telegram Stars
    prices: [{ label: `${amount} ⭐`, amount: amount }],
    start_parameter: "topup",
    need_shipping_address: false,
    is_flexible: false,
  };

  console.log("[Stars] sendInvoice body:", JSON.stringify(body, null, 2));

  const response = await fetch(`${TELEGRAM_API}/sendInvoice`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const data = await response.json();

  console.log("[Stars] sendInvoice response:", JSON.stringify(data, null, 2));

  if (!data.ok) {
    console.error("[Stars] sendInvoice error:", data);
    throw new Error(data.description || "Failed to create invoice");
  }

  if (!data.result?.url) {
    console.error("[Stars] No URL in response:", data);
    throw new Error("No invoice URL in response");
  }

  return data;
}

// ✅ Подтверждение оплаты
async function answerPreCheckoutQuery(preCheckoutQueryId, ok, errorMessage) {
  const response = await fetch(`${TELEGRAM_API}/answerPreCheckoutQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pre_checkout_query_id: preCheckoutQueryId,
      ok: ok,
      error_message: errorMessage,
    }),
  });
  return response.json();
}

// 📦 Обработка успешной покупки ⭐
async function handleSuccessfulPayment(payment) {
  const userId = String(payment.from.id);
  const amount = payment.total_amount; // количество ⭐
  const payload = payment.invoice_payload;

  console.log("[Stars] Successful payment:", { userId, amount, payload });

  // Сохраняем ⭐ на баланс (1:1)
  const balanceKey = `andrusho:balance:${userId}`;
  const balance = (await kvGet(balanceKey)) || {
    stars: 0,
    spent: 0,
    earned: 0,
  };
  balance.stars = (balance.stars || 0) + amount;
  balance.earned = (balance.earned || 0) + amount;
  await kvSet(balanceKey, balance, 86400);

  // Логируем пополнение
  const historyKey = `andrusho:history:${userId}`;
  const history = (await kvGet(historyKey)) || [];
  history.unshift({
    type: "topup",
    amount: amount,
    currency: "stars",
    timestamp: Date.now(),
    note: "Покупка ⭐",
  });
  if (history.length > 100) history.length = 100;
  await kvSet(historyKey, history, 86400);

  console.log(`[Stars] User ${userId} bought ${amount} ⭐`);

  return { userId, amount };
}

// 📊 Получить баланс пользователя
async function getUserBalance(userId) {
  const balanceKey = `andrusho:balance:${userId}`;
  const balance = await kvGet(balanceKey);
  return balance || { stars: 0, spent: 0, earned: 0 };
}

module.exports = {
  createStarsInvoice,
  answerPreCheckoutQuery,
  handleSuccessfulPayment,
  getUserBalance,
  kvGet,
  kvSet,
};
