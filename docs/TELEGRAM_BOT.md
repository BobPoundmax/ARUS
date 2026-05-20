# Telegram bot (@arus_pool_bot)

## What BotFather configures

In [@BotFather](https://t.me/BotFather):

- **API token** → `TELEGRAM_BOT_TOKEN` in Render / `.env`
- **Menu button / Web App URL** → your static TMA host (e.g. `https://arus-1rpu.onrender.com`)

BotFather does **not** expose a “webhook URL” field. Webhooks are registered via the Bot API (below).

## Webhook (incoming `/start` and messages)

After the API is deployed with HTTPS:

1. Set env on the **API Web Service** only (not Cron, not static sites):
   - `TELEGRAM_BOT_TOKEN` — from BotFather (same token as for Mini App `initData`)
   - `TELEGRAM_WEBHOOK_SECRET` — **you invent this** (random 16+ chars); not from BotFather
   - `TMA_PUBLIC_URL` — HTTPS Mini App URL for the “Open ARUS” button (optional if `CORS_ORIGIN` lists the main TMA host)

2. **Redeploy** the API after changing env. On startup, logs should **not** show `TELEGRAM_WEBHOOK_SECRET is unset`.

3. Register the webhook once (secret in URL must match Render env exactly).

   Use **POST** with JSON body. The Bot API path must include the literal prefix **`bot`** before the token.

   | Wrong (404 Not Found) | Correct |
   |----------------------|---------|
   | `https://api.telegram.org/<TOKEN>/setWebhook` | `https://api.telegram.org/bot<TOKEN>/setWebhook` |

   Example for production API host:

```bash
curl -sS -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d "{\"url\":\"https://arus-api-7tzm.onrender.com/telegram/webhook/<TELEGRAM_WEBHOOK_SECRET>\"}"
```

   PowerShell:

```powershell
$token = "<TELEGRAM_BOT_TOKEN>"
$secret = "<TELEGRAM_WEBHOOK_SECRET>"
$body = @{ url = "https://arus-api-7tzm.onrender.com/telegram/webhook/$secret" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/setWebhook" -ContentType "application/json" -Body $body
```

4. Verify:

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
