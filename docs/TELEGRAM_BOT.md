# Telegram bot (@arus_pool_bot)

## What BotFather configures

In [@BotFather](https://t.me/BotFather):

- **API token** → `TELEGRAM_BOT_TOKEN` in Render / `.env`
- **Menu button / Web App URL** → your static TMA host (e.g. `https://arus-1rpu.onrender.com`)

BotFather does **not** expose a “webhook URL” field. Webhooks are registered via the Bot API (below).

## Webhook (incoming `/start` and messages)

After the API is deployed with HTTPS:

1. Set env on the **API Web Service**:
   - `TELEGRAM_WEBHOOK_SECRET` — random string (16+ chars), used in the URL path
   - `TMA_PUBLIC_URL` — HTTPS Mini App URL for the “Open ARUS” button (optional if `CORS_ORIGIN` lists the main TMA host)

2. Register the webhook once:

```bash
curl -sS -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d "{\"url\":\"https://<api-host>/telegram/webhook/<TELEGRAM_WEBHOOK_SECRET>\"}"
```

3. Verify:

```bash
curl -sS "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/getWebhookInfo"
```

The API route is implemented in `apps/api/src/routes/telegramWebhook.ts`. If `TELEGRAM_WEBHOOK_SECRET` is unset, the route is not registered (local dev without webhook is fine).

## Outgoing notifications

Sent from the same API process (no extra Render service):

| Event | When |
|-------|------|
| Welcome | User sends `/start` |
| Rebalance success | Auto-rebalance job fully `completed` in worker |
| Low credit | USD credit becomes `<= 0` (once per transition) |

Requires the user to have pressed **Start** so `profiles.telegram_chat_id` is stored.

Cron for rebalance is unchanged: `POST /internal/worker/tick` — see [RENDER_CRON.md](./RENDER_CRON.md).
