# ARUS

Telegram Mini App for managing Uniswap v3 positions. Bot: [@arus_pool_bot](https://t.me/arus_pool_bot).

## Repository layout

| Path | Role |
|------|------|
| `apps/web` | TMA UI (Vite + React) |
| `apps/api` | Fastify REST API, Drizzle + PostgreSQL, `/internal/worker/tick` |
| `packages/contracts` | Chain metadata |
| `packages/domain` | Pure domain helpers (e.g. token sorting) |
| `packages/sdk-api` | Shared DTOs / types |
| `packages/jobs` | Worker constants; job execution is in `apps/api` |

Implementation order: UI shell → API → worker (cron). **[Full plan (English)](docs/PLAN.md)** — sections §0–§19; delivery phases in §17.

## Setup

```bash
cp .env.example .env
# Required for API: TELEGRAM_BOT_TOKEN, DATABASE_URL, JWT_SECRET, PK_ENCRYPTION_KEY, INTERNAL_WORKER_SECRET
npm install
```

### Database (local)

```bash
docker compose up -d postgres
# Set DATABASE_URL=postgres://arus:arus@127.0.0.1:5432/arus in .env
# First run: RUN_MIGRATIONS=1 in .env so API applies SQL in apps/api/drizzle on startup
```

### Dev servers

Terminal 1 — API (port 3000):

```bash
npm run dev --workspace @arus/api
```

Terminal 2 — Web (port 5173, proxies `/api` → API):

```bash
npm run dev --workspace @arus/web
```

Set `CORS_ORIGIN=http://localhost:5173` in `.env` for cookie auth from the Vite dev server.

### Render Cron (production)

**Telegram bot** (welcome on `/start`, rebalance notifications): see [docs/TELEGRAM_BOT.md](docs/TELEGRAM_BOT.md).

Create a **Cron Job** that `POST`s to `https://<your-api-host>/internal/worker/tick` with header `X-Internal-Token: <INTERNAL_WORKER_SECRET>`. Use a **single** `https://` prefix in the URL (avoid `https://https://...`). Set the same `INTERNAL_WORKER_SECRET` value on both the **API Web Service** and the **Cron Job** environment. Example:

```bash
curl -sS -X POST "https://<your-api-host>/internal/worker/tick" \
  -H "X-Internal-Token: $INTERNAL_WORKER_SECRET"
```

Optionally set `WORKER_POLL_MS` on the API service for in-process polling (not reliable on sleeping free tiers — prefer Cron). See [docs/RENDER_CRON.md](docs/RENDER_CRON.md) for the auto-rebalance worker flow.

### WC auto-rebalance on Base (delegate)

Code is in the repo; production requires deploy per chain + `WC_AUTO_REBALANCE_CHAIN_IDS` allowlist (`REBALANCE_DELEGATE_ADDRESS_<chainId>`, `REBALANCE_RELAYER_PRIVATE_KEY`). Checklist: [docs/DEPLOY_WC_DELEGATION.md](docs/DEPLOY_WC_DELEGATION.md). Base-only steps: [docs/DEPLOY_WC_DELEGATION_BASE.md](docs/DEPLOY_WC_DELEGATION_BASE.md).

### Legal checklist

See [docs/LEGAL.md](docs/LEGAL.md).

## License

Proprietary — all rights reserved unless stated otherwise.
