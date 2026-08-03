/**
 * ANDRUSHO — Payment API (только ⭐)
 * -------------------------------------------------------------
 * Единственная валюта: Telegram Stars (⭐)
 * Пополнение: покупка ⭐ через Telegram
 * Вывод: отправка ⭐ на баланс пользователя
 * GRAM: зарезервировано для крипто-кошелька (скоро)
 */

try { require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') }); } catch (e) {}

const {
  kvGet,
  kvSet,
  createStarsInvoice,
  getUserBalance,
} = require("./telegram-stars");

// Обновить баланс ⭐
async function updateBalance(userId, delta, note) {
  const key = `andrusho:balance:${userId}`;
  const balance = (await kvGet(key)) || { stars: 0, spent: 0, earned: 0 };
  balance.stars = (balance.stars || 0) + delta;
  if (delta < 0) balance.spent = (balance.spent || 0) + Math.abs(delta);
  else balance.earned = (balance.earned || 0) + delta;
  await kvSet(key, balance, 86400);

  const historyKey = `andrusho:history:${userId}`;
  const history = (await kvGet(historyKey)) || [];
  history.unshift({
    type: note || "transaction",
    amount: delta,
    currency: "stars",
    timestamp: Date.now(),
  });
  if (history.length > 100) history.length = 100;
  await kvSet(historyKey, history, 86400);

  return balance;
}

// Проверка достаточности средств (в ⭐)
async function hasEnough(userId, amount) {
  const balance = await getUserBalance(userId);
  return (balance.stars || 0) >= amount;
}

// Применить услугу (в ⭐)
async function applyService(userId, serviceId, chatId) {
  const serviceKey = `andrusho:service:${serviceId}`;
  const service = await kvGet(serviceKey);
  if (!service) throw new Error("Service not found");

  switch (service.type) {
    case "rename":
      await kvSet(`andrusho:username:${userId}`, service.value, 86400);
      return { action: "rename", value: service.value };

    case "color":
      await kvSet(`andrusho:color:${userId}`, service.value, 86400);
      return { action: "color", value: service.value };

    case "vip": {
      const vipExpiry = Date.now() + service.days * 24 * 60 * 60 * 1000;
      await kvSet(`andrusho:vip:${userId}`, vipExpiry, 86400);
      return { action: "vip", days: service.days, expiry: vipExpiry };
    }

    default:
      throw new Error("Unknown service type");
  }
}

// ============================================================
// ОСНОВНОЙ ОБРАБОТЧИК
// ============================================================
module.exports = async (req, res) => {
  const origin = req.headers.origin || "*";
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-user-id");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  // Определяем userId из разных источников
  const userId =
    req.query.userId || req.headers["x-user-id"] || req.body?.userId;
  const chatId = req.query.chatId || req.body?.chatId;

  // Нормализуем pathname (убираем query string для сравнения)
  const reqPath = (req.url || "").split("?")[0];

  // ========== ПОЛУЧИТЬ БАЛАНС ==========
  if (req.method === "GET" && reqPath === "/api/payment") {
    if (!userId) {
      return res.status(400).json({ ok: false, error: "userId required" });
    }
    const balance = await getUserBalance(userId);
    return res.status(200).json({ ok: true, balance });
  }

  // ========== ИСТОРИЯ ==========
  if (req.method === "GET" && reqPath === "/api/payment/history") {
    if (!userId) {
      return res.status(400).json({ ok: false, error: "userId required" });
    }
    const historyKey = `andrusho:history:${userId}`;
    const history = (await kvGet(historyKey)) || [];
    return res.status(200).json({ ok: true, history: history.slice(0, 50) });
  }

  // ========== КУПИТЬ ⭐ (СОЗДАТЬ ИНВОЙС) ==========
  if (req.method === "POST" && req.body?.action === "topup") {
    const { userId, chatId, amount } = req.body;

    console.log("[payment] topup request:", { userId, chatId, amount });

    if (!userId || !chatId || !amount) {
      return res
        .status(400)
        .json({ ok: false, error: "Missing params: userId, chatId, amount" });
    }

    if (amount < 1 || amount > 10000) {
      return res
        .status(400)
        .json({ ok: false, error: "Amount must be between 1 and 10000 stars" });
    }

    try {
      const result = await createStarsInvoice(
        chatId,
        `topup_${userId}_${Date.now()}`,
        amount,
        `Покупка ${amount} ⭐`,
        `Покупка ${amount} Telegram Stars для игры в ANDRUSHO`,
      );

      console.log("[payment] Invoice created:", result);

      return res.status(200).json({
        ok: true,
        invoice: result,
        amount: amount,
        url: result.result?.url,
      });
    } catch (error) {
      console.error("[payment] topup error:", error);
      return res.status(500).json({
        ok: false,
        error: error.message || "Failed to create invoice",
      });
    }
  }

  // ========== ВЫВОД ⭐ ==========
  if (req.method === "POST" && req.body?.action === "withdraw") {
    const { userId, chatId, amount } = req.body;
    if (!userId || !chatId || !amount) {
      return res
        .status(400)
        .json({ ok: false, error: "Missing params: userId, chatId, amount" });
    }

    const starsAmount = Math.floor(amount);
    if (starsAmount < 1) {
      return res
        .status(400)
        .json({ ok: false, error: "Minimum withdrawal: 1 ⭐" });
    }

    if (!(await hasEnough(userId, starsAmount))) {
      const balance = await getUserBalance(userId);
      return res.status(400).json({
        ok: false,
        error: "Insufficient ⭐",
        balance,
        needed: starsAmount,
      });
    }

    // Списываем ⭐
    await updateBalance(userId, -starsAmount, `withdraw:${starsAmount}⭐`);

    try {
      const { BOT_TOKEN } = process.env;
      const response = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/sendStars`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            stars: starsAmount,
          }),
        },
      );
      const data = await response.json();
      if (data.ok) {
        return res.status(200).json({
          ok: true,
          message: `Выведено ${starsAmount} ⭐`,
          stars: starsAmount,
        });
      } else {
        // Возвращаем ⭐ при ошибке
        await updateBalance(
          userId,
          starsAmount,
          `withdraw_refund:${starsAmount}⭐`,
        );
        return res.status(500).json({ ok: false, error: data.description });
      }
    } catch (e) {
      await updateBalance(
        userId,
        starsAmount,
        `withdraw_refund:${starsAmount}⭐`,
      );
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  // ========== ПОКУПКА УСЛУГИ ==========
  if (req.method === "POST" && req.body?.action === "purchase") {
    const { userId, serviceId, chatId } = req.body;
    if (!userId || !serviceId) {
      return res
        .status(400)
        .json({ ok: false, error: "Missing params: userId, serviceId" });
    }

    const serviceKey = `andrusho:service:${serviceId}`;
    const service = await kvGet(serviceKey);
    if (!service) {
      return res.status(404).json({ ok: false, error: "Service not found" });
    }

    if (!service.enabled) {
      return res.status(400).json({ ok: false, error: "Service is disabled" });
    }

    const price = service.price; // в ⭐

    // Проверяем баланс
    if (!(await hasEnough(userId, price))) {
      const balance = await getUserBalance(userId);
      return res.status(400).json({
        ok: false,
        error: "Insufficient ⭐",
        balance,
        needed: price,
      });
    }

    // Списываем ⭐
    await updateBalance(userId, -price, `purchase:${serviceId}`);

    try {
      const result = await applyService(userId, serviceId, chatId);
      return res.status(200).json({
        ok: true,
        message: service.success_message || "Услуга активирована",
        result,
      });
    } catch (e) {
      await updateBalance(userId, price, `refund:${serviceId}`);
      return res.status(500).json({
        ok: false,
        error: "Service application failed, refunded",
        message: e.message,
      });
    }
  }

  // ========== ПОЛУЧИТЬ УСЛУГИ ==========
  if (req.method === "GET" && reqPath === "/api/payment/services") {
    const servicesKey = "andrusho:services";
    let services = await kvGet(servicesKey);
    if (!services) {
      services = [
        {
          id: "rename",
          name: "Сменить ник",
          description: "Изменить отображаемое имя",
          price: 5,
          currency: "stars",
          type: "rename",
          enabled: true,
          success_message: "Ник изменён!",
        },
        {
          id: "color",
          name: "Цвет ника",
          description: "Изменить цвет ника в игре",
          price: 3,
          currency: "stars",
          type: "color",
          enabled: true,
          success_message: "Цвет изменён!",
        },
        {
          id: "vip_7",
          name: "VIP 7 дней",
          description: "VIP-статус на 7 дней",
          price: 20,
          currency: "stars",
          type: "vip",
          days: 7,
          enabled: true,
          success_message: "VIP активирован на 7 дней!",
        },
        {
          id: "vip_30",
          name: "VIP 30 дней",
          description: "VIP-статус на 30 дней",
          price: 70,
          currency: "stars",
          type: "vip",
          days: 30,
          enabled: true,
          success_message: "VIP активирован на 30 дней!",
        },
      ];
      await kvSet(servicesKey, services, 86400);
    }
    return res.status(200).json({ ok: true, services });
  }

  return res.status(404).json({ ok: false, error: "Not found" });
};
