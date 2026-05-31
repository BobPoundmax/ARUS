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

## Admin Mini App (`apps/admin`)

Static site: `https://telegram-mini-admin.onrender.com` (build `npm run build -w @arus/admin`, publish `apps/admin/dist`, set `VITE_API_URL` to the public API base).

Admin access is **not stored in the database**. After Telegram `initData` is verified, the API checks an env allowlist on the **API Web Service**:

| Variable | Purpose |
|----------|---------|
| `ADMIN_ALLOWED_TELEGRAM_USERNAMES` | Comma-separated `@username` values **without** `@` (case-insensitive) |
| `ADMIN_ALLOWED_TELEGRAM_IDS` | Comma-separated numeric Telegram user IDs (stable; preferred) |
| `ADMIN_TELEGRAM_BOT_TOKEN` | Optional. Token of the bot whose Menu Button opens the admin Mini App. If unset, `TELEGRAM_BOT_TOKEN` is used |

If both allowlists are empty, every operator gets **403** `admin_forbidden` and the admin UI shows a decoy screen (“Use the main ARUS pool bot…”).

### Which bot opens the admin app?

- **Same bot as the main TMA (`@arus_pool_bot`):** set only the allowlist vars; leave `ADMIN_TELEGRAM_BOT_TOKEN` unset.
- **Dedicated admin bot:** set `ADMIN_TELEGRAM_BOT_TOKEN` to that bot’s token from BotFather. The Menu Button URL must be `https://telegram-mini-admin.onrender.com`.

Check in [@BotFather](https://t.me/BotFather) → your bot → **Menu Button** / Web App URL.

### Admin bot chat (`/start` + Open admin panel button)

When `ADMIN_TELEGRAM_BOT_TOKEN` is **different** from `TELEGRAM_BOT_TOKEN`, the API registers a separate webhook for the admin bot only.

1. On the **API Web Service** env:
   - `ADMIN_TELEGRAM_BOT_TOKEN` — admin bot token from BotFather
   - `ADMIN_TELEGRAM_WEBHOOK_SECRET` — optional; if unset, `TELEGRAM_WEBHOOK_SECRET` is used
   - `ADMIN_TMA_PUBLIC_URL` — optional; defaults to the `admin` origin in `CORS_ORIGIN` or `https://telegram-mini-admin.onrender.com`

2. **Redeploy** the API. Logs should show `Admin Telegram webhook route active at POST /telegram/admin/webhook/...`.

3. Register the webhook **with the admin bot token** (not `@arus_pool_bot`).

   Script (recommended):

```powershell
$env:ADMIN_TELEGRAM_BOT_TOKEN = "<token>"
$env:TELEGRAM_WEBHOOK_SECRET = "<secret>"
.\scripts\set-admin-telegram-webhook.ps1
```

   Full setup (Render env + deploy + webhook + verify):

```powershell
$env:RENDER_API_KEY = "rnd_..."
$env:ADMIN_TELEGRAM_BOT_TOKEN = "<token>"
$env:TELEGRAM_WEBHOOK_SECRET = "<secret>"
.\scripts\setup-admin-telegram-start.ps1 -RegisterWebhook
```

   Or with `set-render-admin-env.ps1` after deploy:

```powershell
.\scripts\set-render-admin-env.ps1 -AdminBotToken "<token>" -WebhookSecret "<secret>" -RegisterWebhook
```

   Manual curl:

```bash
curl -sS -X POST "https://api.telegram.org/bot<ADMIN_TELEGRAM_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d "{\"url\":\"https://arus-api-7tzm.onrender.com/telegram/admin/webhook/<SECRET>\"}"
```

   PowerShell:

```powershell
$token = "<ADMIN_TELEGRAM_BOT_TOKEN>"
$secret = "<ADMIN_TELEGRAM_WEBHOOK_SECRET or TELEGRAM_WEBHOOK_SECRET>"
$body = @{ url = "https://arus-api-7tzm.onrender.com/telegram/admin/webhook/$secret" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$token/setWebhook" -ContentType "application/json" -Body $body
```

4. Verify:

```powershell
.\scripts\set-admin-telegram-webhook.ps1 -VerifyOnly
# or full check (Render env + webhook):
.\scripts\verify-admin-telegram-setup.ps1
```

```bash
curl -sS "https://api.telegram.org/bot<ADMIN_TELEGRAM_BOT_TOKEN>/getWebhookInfo"
```

Implementation: `apps/api/src/routes/adminTelegramWebhook.ts`, welcome copy in `apps/api/src/lib/adminTelegramBotCopy.ts`.

If `ADMIN_TELEGRAM_BOT_TOKEN` equals `TELEGRAM_BOT_TOKEN`, the admin webhook is not registered — use the main bot `/start` flow instead.

### Admin bot operator notifications

When the admin bot uses a **dedicated token**, operators on the allowlist receive Telegram messages in the **admin bot chat** (not `@arus_pool_bot`):

| Event | When |
|-------|------|
| New user | First registration (`POST /auth/telegram` or `/start` on the main bot with a new `users` row) |
| Balance top-up | NOWPayments IPN `payment_status === finished` (first credit per payment) |

Requirements:

- Operator must send **`/start`** in the admin bot at least once (stores `profiles.admin_telegram_chat_id`).
- Allowlist entries are deduplicated by **Telegram user ID**: if you are listed under both `ADMIN_ALLOWED_TELEGRAM_IDS` and `ADMIN_ALLOWED_TELEGRAM_USERNAMES`, you receive **one** message, not two.
- Username-only allowlist entries are resolved via `users.telegram_username` when a matching row exists.

Implementation: `apps/api/src/lib/adminTelegramNotify.ts`, recipients in `apps/api/src/admin/adminOperatorRecipients.ts`.

### Restore admin access

1. On Render → **arus-api** → **Environment**, add (or import from [`scripts/render-admin-env.snippet.env`](../scripts/render-admin-env.snippet.env)):

   ```env
   ADMIN_ALLOWED_TELEGRAM_USERNAMES=IvanVinnikov
   ADMIN_ALLOWED_TELEGRAM_IDS=378939739
   ```

2. **Save and deploy** the API service.

3. Fully close and reopen the admin Mini App in Telegram.

Automation (requires [Render API key](https://dashboard.render.com/u/settings#api-keys)):

```powershell
$env:RENDER_API_KEY = "rnd_..."
.\scripts\set-render-admin-env.ps1
```

CORS: if `CORS_ORIGIN` is unset in production, the API falls back to hardcoded origins in `apps/api/src/lib/prodOrigins.ts` (includes the admin static site).
