# ARUS

Telegram Mini App for managing Uniswap v3 positions. Bot: [@arus_pool_bot](https://t.me/arus_pool_bot).

## Repository layout

| Path | Role |
|------|------|
| `apps/web` | TMA UI (Vite + React — to be wired in Phase 1) |
| `apps/api` | Fastify REST API |
| `packages/contracts` | Addresses, ABIs |
| `packages/domain` | Pure domain logic (ticks, planning) |
| `packages/sdk-api` | Shared DTOs / types between web and API |
| `packages/jobs` | Background job helpers; tick handler lives with API |

Implementation order: UI shell → API → worker (cron). See project plan in `.cursor/plans/` or internal docs.

## Setup

```bash
cp .env.example .env
# fill TELEGRAM_BOT_TOKEN and other secrets locally — never commit .env
npm install
```

## License

Proprietary — all rights reserved unless stated otherwise.
