/**
 * ANDRUSHO — Установка Webhook для бота
 * -------------------------------------------------------------
 * Запускается один раз вручную через браузер.
 * Устанавливает webhook для бота, чтобы он получал обновления.
 *
 * Откройте в браузере: https://ваш-домен.vercel.app/api/bot-setup
 */

try { require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') }); } catch (e) {}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const token = process.env.BOT_TOKEN;
  if (!token) {
    return res.status(400).json({
      ok: false,
      error: "BOT_TOKEN not set in environment variables",
    });
  }

  const vercelUrl = process.env.VERCEL_URL || req.headers.host;
  const webhookUrl = `https://${vercelUrl}/api/bot`;

  try {
    // Проверяем бота
    const meResponse = await fetch(
      `https://api.telegram.org/bot${token}/getMe`,
    );
    const meData = await meResponse.json();

    if (!meData.ok) {
      return res.status(400).json({
        ok: false,
        error: "Invalid BOT_TOKEN",
        description: meData.description,
      });
    }

    // Устанавливаем webhook
    const webhookResponse = await fetch(
      `https://api.telegram.org/bot${token}/setWebhook?url=${encodeURIComponent(webhookUrl)}`,
      { method: "GET" },
    );
    const webhookData = await webhookResponse.json();

    if (!webhookData.ok) {
      return res.status(500).json({
        ok: false,
        error: "Failed to set webhook",
        description: webhookData.description,
      });
    }

    return res.status(200).json({
      ok: true,
      description: webhookData.description || "Webhook was set successfully",
      webhookUrl: webhookUrl,
      bot: {
        id: meData.result.id,
        username: meData.result.username,
        name: meData.result.first_name,
      },
      instructions: {
        getWebhookInfo: `https://api.telegram.org/bot${token}/getWebhookInfo`,
        deleteWebhook: `https://api.telegram.org/bot${token}/deleteWebhook`,
      },
    });
  } catch (error) {
    console.error("[bot-setup] Error:", error);
    return res.status(500).json({
      ok: false,
      error: "Internal server error",
      message: error.message,
    });
  }
};
