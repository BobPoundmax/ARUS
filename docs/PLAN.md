---
name: ARUS — TMA Uniswap v3 MVP
overview: "Product ARUS; Telegram @arus_pool_bot. Delivery: TMA UI/UX → API → worker (cron). Monorepo; Render; PK disclaimer; §5.2 KMS roadmap."
todos:
  - id: frontend-routes
    content: "Phase 1: TMA UI — routes §3.4, header, list/form/detail/settings, mock data"
    status: pending
  - id: i18n
    content: "Phase 1: i18next en/ru + key skeleton per screen"
    status: pending
  - id: header-native-balance
    content: "Phase 1: header — native balance for UI chain only (§11)"
    status: pending
  - id: bootstrap-monorepo
    content: "Phase 2: monorepo, Docker, .env.example, CI, Render paths (§3.1)"
    status: pending
  - id: db-schema
    content: "Phase 2: PostgreSQL — users, wallets, positions, jobs, migrations"
    status: pending
  - id: auth-telegram
    content: "Phase 2: initData, JWT/httpOnly, users/profiles"
    status: pending
  - id: registry-rpc
    content: "Phase 2: registry §6, RPC fallback"
    status: pending
  - id: domain-uniswap
    content: "Phase 2: packages/domain — ticks, planner"
    status: pending
  - id: api-crud-sync
    content: "Phase 2: API discover/sync, CRUD, jobs"
    status: pending
  - id: wallet-wc
    content: "Phase 2: WalletConnect — calldata, sign on client"
    status: pending
  - id: wallet-pk-kms
    content: "Phase 2: PK + disclaimer §5.2, KMS roadmap"
    status: pending
  - id: worker-bullmq
    content: "Phase 3: Postgres queue, tick, Render Cron (§9) — last"
    status: pending
  - id: tests-observability
    content: "Ongoing/final: tests, logs, metrics"
    status: pending
isProject: false
---

<!-- Canonical full plan: committed at docs/PLAN.md in the ARUS repo. Use this path for README and PRs. -->

# Implementation plan: ARUS — TMA for Uniswap v3 (NPM)

**Product / repo name:** **ARUS**. **Telegram bot:** [**@arus_pool_bot**](https://t.me/arus_pool_bot) — Mini App entry, outgoing notifications, and `initData` verification (server uses `TELEGRAM_BOT_TOKEN` for this bot).

## 0. Requirements clarification

- **Default UI chain:** §3.1 mentions Ethereum; §6 locks **Base (8453)** — use **8453** as `uiDefaultChainId` in product and migrations to avoid drift.
- **Address for discover/sync:** still required on-chain (NFTs bound to `owner`), but the address **always comes from the connection**: WalletConnect — selected account; private key — derived address. **No separate “watch address” mode (manual third-party read-only address) in MVP** — WC + PK import only (product simplification).
- **MVP automation (decision):** background worker runs **only `sync`** on a schedule for positions with automation enabled. **Automatic rebalance/collect in the worker is out of MVP** — user initiates those in the UI (WC or PK). Auto-rebalance on server with PK — defer past MVP (or separate release with separate ToS).

---

## 0.2 Infrastructure dependencies (current state)

**Status:** HTTPS domain for the Mini App may still be pending; the Telegram bot **@arus_pool_bot** is the production target — if Web App URL / TLS are not wired yet, that **blocks e2e testing in real Telegram** but **does not block** backend and UI development.

**Needed before production acceptance:**

1. **Bot @arus_pool_bot in BotFather** — bot token, Web App enabled (front-end URL over HTTPS).
2. **Domain with valid TLS** — static hosting for TMA (and reverse proxy to API if needed); Telegram only opens HTTPS.
3. **Linkage:** set Mini App URL in bot menu/button settings; domain must match where the app is served (for `initData` and Telegram policy).

**Work plan:** in **phase 0 / bootstrap** include checklist “get bot + domain”; in parallel — local development with **mock `initData`** (tests/Postman) and **ngrok/tunnel** for early Telegram integration checks (optional).

**Bot token:** issued to you; repository keeps only **`.env.example`** listing variables; real values in **`.env`** (`.gitignore`). **`TELEGRAM_BOT_TOKEN`** is required for server-side `initData` signature verification.

### 0.2.1 First §19 item (deployment): pros/cons and “no self-hosting”

**Deployment options (from §19):**

| Approach | Pros | Cons |
|----------|------|------|
| **Single VPS + Docker Compose** | Everything in one place: API, worker, Postgres, Redis, static front or reverse proxy; predictable for the team | **Public IP server** (usually paid VPS) and manual ops: TLS, backups, updates |
| **Managed DB (Postgres/Redis in cloud) + app on VPS/PaaS** | Less DB backup hassle | Often **paid** managed; network/ACL setup between app and DB |
| **Kubernetes** | Scale and orchestration | **Overkill for MVP**, high complexity |

**Can we have “works in TMA” with no hosting and no paid servers right away?**

- **No public HTTPS at all is unrealistic** for **real** Mini App opens from Telegram: the client loads the page only via **`https://...`**, not `http://localhost` on the user’s phone.
- **Local first is normal:** `docker compose` on your machine, API + DB + Redis, front on localhost, API verified via tests and **mock `initData`** — most code is written **before** the first tap in Telegram.
- **No own VPS but “like TMA”:** use a **tunnel** (ngrok, Cloudflare Tunnel, etc.) — local port gets a **public HTTPS URL**; set it in BotFather. Often a **free** tier; downsides — unstable URL, limits, **not production**.
- **No own hardware:** static + API on **Render** (or similar PaaS) on free/conditional tiers — see §3.1.

**Practical takeaway:** development **starts locally**; testing **inside Telegram** needs **at least one** public HTTPS (tunnel or free hosting). **Paid VPS is not required** for the very first integration test with the bot.

**Where to get free public HTTPS (typical options; provider terms change — verify on their site):**

- **Front only (static SPA):** in this plan — **Render Static Site**; otherwise common options: Netlify, Cloudflare Pages, GitHub Pages (for other projects).
- **Backend + worker + DB on free tier:** [Render](https://render.com), [Fly.io](https://fly.io), [Railway](https://railway.app) — often free/credit start; RAM/sleep/build limits; Redis/Postgres sometimes as add-ons.
- **Tunnel to local machine (no cloud deploy):** [ngrok](https://ngrok.com), [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/) — HTTPS URL to your `localhost`; good for first Telegram tests; free tier with limits/temporary URLs.

**Prod without VPS:** this project — **Render Static Site** (TMA) + **Render Web Service** (API) + **Render Postgres** + **Cron Job** (§3.1); free tier limits — on Render’s site; upgrade billing in the same account if needed.

### 0.2.2 Deployment layers: don’t confuse Neon with Render (where the names came from)

This refers to **different service roles**, not “pick one from a list”.

| Layer | Role | Typical names in this plan |
|-------|------|------------------------------|
| **PostgreSQL (data)** | Where user, position, `jobs` DB lives | **[Neon](https://neon.tech)** or **[Supabase](https://supabase.com)** (both managed Postgres; pick **one** as `DATABASE_URL` source). **Not** where your Node code runs. |
| **Redis** | BullMQ queue | **[Upstash](https://upstash.com)** — **not needed in this MVP plan**, queue in Postgres (§9). |
| **Node runtime (API)** | Where **Fastify** + poller run | **[Render](https://render.com)**, **[Fly.io](https://fly.io)**, **[Railway](https://railway.app)** — **PaaS for apps**: they run a container/process with your code. **Neon Postgres does not run your API** — you need at least one such platform or a VPS. |

**Conclusion for this project:** **`DATABASE_URL`** (Render Postgres or Neon/Supabase) + **Web Service (API)** + **Static Site (TMA)** + **Cron Job** on **[Render](https://render.com)** in one account; **Fly / Railway** remain backups.

**DB decision:** defaults discussed were **Neon** (primary) and **Supabase** (fallback). Alternative — **managed PostgreSQL on [Render](https://render.com)** in the same account as the app: single billing, easier **paid upgrade later** without vendor migration. Same DB schema (Prisma/Drizzle migrations).

**“All on Render” option (consider for prod simplicity):**

| Render service | Role |
|----------------|------|
| **PostgreSQL** | `DATABASE_URL`, users, positions, `jobs` tables |
| **Web Service** | Fastify (REST), optional light `setInterval` in dev only |
| **Cron Job** | On schedule (e.g. every 1–5 min) **HTTP** to `POST /internal/worker/tick` with secret — less painful than relying on awake Web Service; check current syntax and free tier limits in [Render docs](https://render.com/docs) |

Pros: **single provider**, predictable path to paid (more RAM, no sleep, higher DB limits). Cons: same free tier limits (possible Web Service sleep — **Cron Job** compensates with regular tick). **Neon** stays a good choice if you want DB separate or branching — does not conflict with Render for API.

**Render / Fly / Railway and background poller (“worker in API”):** **free** web tiers often **sleep** after idle: process is not running 24/7 until an HTTP request hits it. Then **`setInterval` does not run** while the instance sleeps — your observation is correct for that mode.

| Platform | Background note |
|----------|-------------------|
| **Render** (typical **Web Service** on free) | After sleep, poller **does not tick** until something wakes the service. **Mitigation:** **Cron Job** on Render (see table above) or external cron → `POST /internal/worker/tick`; or paid **always-on**; or Render **Background Worker** — separate process if isolation needed. |
| **Fly.io** | **Machines** can stay **always on** (within free allowance — check limits); often friendlier to **long-lived** `setInterval` than sleeping web free tier. |
| **Railway** | Depends on plan/credits; check **sleep** and background behavior. Often combine with **cron** as safety net. |

**Practical MVP recommendation:** implement **`POST /internal/worker/tick`** (one pass over `jobs`) **plus** optional `setInterval` for local dev; in prod — **Render Cron Job** (if full stack on Render) or **external cron** → tick. Fly — if you need always-on without schedule.

**Domain:** PaaS usually gives `*.onrender.com` / `*.fly.dev` — enough for HTTPS. Custom domain optional (registrar or Cloudflare DNS).

**Who creates accounts:** **solo developer** creates **Render** (Postgres + services), **[WalletConnect Cloud](https://cloud.walletconnect.com)**, [**@arus_pool_bot**](https://t.me/arus_pool_bot) via **BotFather**; for external DB — **Neon/Supabase**. Secrets — GitHub Secrets / Render env, not chat.

### 0.2.3 API + PostgreSQL + queue in Postgres + worker (no Redis): where to deploy free

**Queue in Postgres** does not need separate Redis — only **DB** and a process that reads `jobs` (§9.1).

**Typical layouts on free/conditional tiers (verify limits on provider sites):**

| Layout | Idea |
|--------|------|
| **Neon (or Supabase) + Render / Fly / Railway** | **Postgres** — Neon or Supabase. **One** web service on Render/Fly/Railway runs **both** Fastify **and** embedded poller (§9.2) — second worker service not required. `DATABASE_URL` points to Neon/Supabase. |
| **Single PaaS** | [Render](https://render.com) / [Fly](https://fly.io) may offer **managed Postgres** + web in one billing; compare free tier vs standalone Neon. |
| **“Worker on API” = one process (MVP choice)** | One Node process: **Fastify** + **`setInterval`** → claim jobs from Postgres (§9.2). No second hosting service. External **cron** → `POST /internal/worker/tick` if provider doesn’t allow long-lived process. |

**Free tier limits:** container sleep after idle, RAM/CPU limits, cold start — design sync with timeouts and idempotency.

---

## 0.4 Project skeleton and `.env.example`

**First iteration delivery (bootstrap):** not only package structure but a **ready environment template** — **`.env.example`** at repo root (or `apps/api/.env.example` if split; pick one canonical path in the plan) with **all** keys used and short comments in README or inline `#`.

**Minimum fields (refine during implementation, extend as features appear):**

| Variable | Purpose |
|----------|---------|
| `TELEGRAM_BOT_TOKEN` | Token for **@arus_pool_bot** from BotFather; **secret**, `.env` only |
| `DATABASE_URL` | PostgreSQL connection string |
| `REDIS_URL` | Only if using BullMQ; not needed with Postgres queue (§1.1, §9) |
| `JWT_SECRET` / `SESSION_SECRET` | Session/JWT signing (or split access/refresh — second key if needed) |
| `RPC_URL_1`, `RPC_URL_10`, `RPC_URL_137`, `RPC_URL_42161`, `RPC_URL_8453` | Public RPC per chain; may use one `RPC_URL_<chainId>` pattern with stubs and comment about fallback list |
| `CORS_ORIGIN` | TMA front origin (after domain exists) |
| `API_PUBLIC_URL` | API base URL (if needed for links/webhooks) |
| `WALLETCONNECT_PROJECT_ID` | WalletConnect project ID (often public, still list in example) |
| `PK_ENCRYPTION_KEY` | Symmetric key for encrypting imported PKs in DB; **before large public prod — migrate to KMS or stronger policy** (§5.2) |
| `NODE_ENV` | `development` / `production` |

**Rules:** never commit `.env`; CI secrets via pipeline env vars. README: “copy `.env.example` → `.env` and fill, including `TELEGRAM_BOT_TOKEN`”.

---

## 0.3 RPC budget: free public only

**Decision:** use **free public** RPC endpoints per `chainId` (fallback lists in config).

**Architecture consequences:**

- **Hard rate limits and instability** — require: exponential backoff, rotating several URLs per chain, **semaphore** on parallel requests, **short cache** for reads (slot0, balances) where appropriate.
- **Worker sync:** batch discover/sync per position; don’t hammer RPC in a tight loop; on `429` / timeout — retry with jitter.
- **NFT enumeration:** `balanceOf` + many `tokenOfOwnerByIndex` — expensive quota; under limits — reduce discover frequency, clear UI messages “RPC unavailable”.
- **Monitoring:** metrics on RPC errors and fallback share; alert on degradation (even on free tier, to know it’s not only code).

**Risk:** data completeness and UX worse than paid dedicated RPC — accepted for MVP; moving to paid key is a separate task without changing app API contracts.

**Where URLs come from (typical):** official chain docs (Ethereum, Base, Polygon, Arbitrum, Optimism), aggregators like [chainlist.org](https://chainlist.org) (verify `chainId` and provider), sometimes public endpoints from chain teams/foundation. For MVP pin **several** URLs per chain from trusted sources + rotate on error.

**Is this “dangerous”:** for **reads** (`eth_call`, `eth_getBalance`, `eth_blockNumber`, etc.) the private key is **not** sent to RPC — risk is not “key stolen via node” but:

| Risk | What it is | Mitigation |
|------|------------|------------|
| Unavailable / 429 | Public nodes rate-limit | Fallback URL, backoff, cache, see above |
| Wrong network | Endpoint for another chain | Check `eth_chainId` / `net_version` at RPC client start |
| Confidentiality | Provider sees **which** contracts and addresses you read (metadata) | Own RPC for paranoids; usually OK for MVP |
| Sending tx via shady RPC | Theoretical non-inclusion or delay (rare on public) | WC: broadcast from client to **known** HTTPS endpoint; don’t use random HTTP URLs |

Summary: free RPC is a **cost ↔ stability and some privacy** tradeoff, not “wallet hacked via RPC” with correct HTTPS and `chainId` checks.

---

## 0.1 WalletConnect: where signing happens and who broadcasts

The point is not *who pays gas* (always the user’s account) but whether the **server sees a signed tx** and **whether it submits to RPC**.

| Option | What happens | Pros | Cons |
|--------|----------------|------|------|
| **A. Broadcast on client only** | API returns `{ chainId, to, data, value }` → wallet signs → **client** calls `eth_sendRawTransaction` on provider | Minimal backend trust: server need not hold raw signed tx; simpler WC security story | Stable RPC on client (or public endpoint for send only); unified tx hash log — client sends hash after success |
| **B. Client signed → server relay** | Client sends **signed raw tx** to API → **server** broadcasts | One RPC key on backend; easier logs/metrics for confirms | Server handles signed raw briefly; need rate limits, policy not to log full body, replay protection |

**MVP recommendation:** **option A (client broadcast)** as primary WC path: backend stays “calldata builder”, wallet is sole sign + send. Optionally add **B** later (e.g. unstable client RPC) with strict API: accept only `eth_sendRawTransaction`-compatible payload, don’t store, forward immediately.

**Record in ADR:** for WC in MVP — client-side broadcast; `/tx/submit` either unused for WC or only notifies API of `txHash` after client send.

---

## 1. Target architecture

```mermaid
flowchart LR
  subgraph client [TMA Client]
    React[React Router]
    TWA[Telegram WebApp SDK]
    WC[WalletConnect]
    PKui[PK import UI]
  end
  subgraph api [API Server one process]
    Auth[Telegram initData verify]
    REST[REST API]
    JobsAPI[Job enqueue]
    Calldata[Tx calldata builder]
    Poll[setInterval job poll]
    Exec[Sync executor]
  end
  subgraph data [Data]
    PG[(PostgreSQL jobs plus data)]
  end
  React --> REST
  TWA --> Auth
  WC --> Calldata
  REST --> PG
  JobsAPI --> PG
  Poll --> PG
  Poll --> Exec
  Exec --> PG
```

**Data flows:**

- **Chain reads:** API and worker use configurable RPC per `chainId`; WC client may call public RPC for UX (balances) but **source of truth for positions** — server sync + DB (or explicit policy: client shows on-chain only, server drives automation).
- **Writes:** calldata built on server (single business logic); signing on client (WC) or server (PK for interactive and background — §5.3).

### 1.1 Why API and Redis; why not “TMA straight to PostgreSQL”

- **Why the mini app can’t connect to DB:** browser/Telegram WebView has no safe way to store **DB credentials**. Embedding connection string in the front exposes it to everyone → **all** data. PostgreSQL access is always **through a server layer** (your API or managed BaaS — still an **API**, just third-party).
- **Why own API here:** **Telegram initData** verification (needs **bot secret**, server-only), **encrypted PK** storage, `telegram_user_id` ↔ data binding, calldata and rules, authorization. Some chain reads could go client-side via public RPC, but secrets and persistence stay behind API.
- **Why Redis:** in the original plan — **BullMQ** broker (background `sync`, retries). **Redis is not mandatory:** alternative — task queue **in PostgreSQL** (table + worker with locks) or MVP simplification — **no separate queue**, sync on user action only, scheduled automation later. Dropping Redis simplifies free deploy (one Neon without Upstash) but changes worker implementation.

---

## 2. Recommended stack

| Layer | Choice | Notes |
|-------|--------|-------|
| Frontend | React 18 + Vite, React Router v6, TanStack Query | TMA — SPA, deeplinks via `tgWebAppStartParam` if needed |
| Telegram | `@twa-dev/sdk` or official `telegram-web-app.js` | Server-side initData validation required |
| Wallet | `@walletconnect/ethereum-provider` + viem/ethers | WC v2; store WC sessions encrypted server-side or opaque ref — ADR |
| Backend | **Node.js + Fastify** (locked) | Same language as front for types; extend without mandatory Nest |
| Jobs | Queue in **PostgreSQL**; **MVP:** poll from **same** process as Fastify (`setInterval`) — §9.2; Redis/BullMQ and separate `apps/worker` — optional later |
| DB | PostgreSQL 15+ | Migrations: Drizzle or Prisma |
| Crypto PK | Encrypt PK in DB with **`PK_ENCRYPTION_KEY` (env)**; **mandatory disclaimer** in UI on import — §5.2; KMS roadmap — §5.2 |
| Contracts | viem + NPM ABIs, SwapRouter02, QuoterV2, Pool | |

---

## 3. Modular monorepo layout

- `apps/web` — TMA UI
- `apps/api` — HTTP API (Fastify), Telegram auth, CRUD, job enqueue; **in MVP — embedded poll loop on `jobs`** (`setInterval` / `setTimeout` chain), shared sync module
- `apps/worker` — **optional** when splitting processes (scale, isolation); else logic stays in `packages/jobs` + invoked from `apps/api`
- `packages/contracts` — addresses, ABI, tick/liquidity helpers
- `packages/domain` — pure logic: range math, “ideal” stable share, swap plan prep (no I/O)
- `packages/sdk-api` — shared DTO/TS types between web and api (optional)

### 3.1 Single GitHub repo and layered deploy on Render

**Decision:** all code in **one GitHub repo**; structure from day one allows **referencing each layer** when configuring Render (multiple services from one repo).

| Folder / layer | Purpose | Typical Render service |
|----------------|---------|---------------------------|
| **`apps/web`** | Vite/React build (static output) | **Static Site** — build root `apps/web/dist` (or `pnpm --filter web build` from monorepo root); public **HTTPS** for Mini App URL configured for **@arus_pool_bot** in BotFather |
| **`apps/api`** | Fastify, REST, poller/tick | **Web Service** — `Dockerfile` in `apps/api` or build/start from root with workspaces; `DATABASE_URL` to Render Postgres |
| **Background (cron)** | Not a separate folder — endpoint on API | **Cron Job** — scheduled HTTP `POST .../internal/worker/tick` (secret in header) |
| **Postgres** | Data | **Render PostgreSQL** (same dashboard) or external Neon/Supabase — §0.2.2 |

**CI:** GitHub Actions — lint/test on PR; deploy via repo linked to Render (auto-deploy on `main`) or manual; secrets — **GitHub Secrets** + **Environment** in Render.

**Vercel is not used in MVP** — TMA static on **Render Static Site** (or Render equivalent), same ecosystem as API.

---

## 4. Telegram authentication and session

1. Client sends `initData` at start (POST `/auth/telegram` or first request with header).
2. Server: HMAC signature check per [Telegram Web Apps docs](https://core.telegram.org/bots/webapp#validating-data-received-via-the-mini-app) (query string sort, `auth_date`, optional `max_age`).
3. Upsert `users` by `telegram_user_id`; issue **JWT** (short access + refresh in httpOnly cookie) **or** httpOnly session only — for TMA, JWT in memory + refresh cookie avoids `localStorage` (XSS).

**CORS / SameSite:** TMA hosting is usually a different origin; CORS only for front domain and `credentials: true` for cookie session.

---

## 5. Two wallet modes (required spec)

### 5.1 WalletConnect

- **Stored:** `topic`, `pairingTopic`, session metadata, accounts list, preferred `chainId` — Sign v2 spec (session serialized **encrypted** in DB or minimal ref if client holds active session).
- **Sign and send:** server returns `{ to, data, value, chainId }`; client signs via WC and **broadcasts from browser** (§0.1). API may only receive `txHash` for position/audit linkage.
- **Automation (MVP):** background **sync**; when policy conditions hit (including rebalance) — **outgoing bot messages** (Bot API), button/Web App link to TMA; **no auto-sign rebalance via WC** — user signs manually; PK execution — §5.2. Background `sync` needs no signing (read-only RPC).

### 5.2 Private key

- **Stored:** ciphertext in DB, **never** plaintext on disk/logs. Encryption key (below) not next to ciphertext in repo.
- **Signing:** decrypt only during signing, in memory, **short TTL**; logs without key material or full private key.

#### PK decryption key: `PK_ENCRYPTION_KEY` in env vs KMS

| Approach | Idea | Pros | Cons |
|----------|------|------|------|
| **Env secret** (`PK_ENCRYPTION_KEY` or similar) | One symmetric key in **server env**; encrypt PK before DB write | Fast, no cloud, OK for **staging / internal** | If **both** DB **and** env leak — keys recoverable; key rotation harder; weaker for **large public prod** |
| **KMS (AWS/GCP/Vault Transit)** | Master key in cloud; app gets **data key** only / decrypt via API (**envelope encryption**) | Audit, rotation, separation; **less trust** in one `.env` file | Cloud account, more infra/time |

**Decision (locked):** first version uses **`PK_ENCRYPTION_KEY` in env** (app symmetric key; don’t commit, don’t log). **Before public production with large user funds** — **migrate to KMS** (or materially **strengthen** master key storage and secret access — equivalent threat model; details in `SECURITY.md` and release task).

**Why KMS later:** PK import is custodial risk; KMS reduces “**both** DB dump **and** env secret leaked”. Env key is a **conscious compromise** with roadmap above.

**Product simplification:** MVP — **WalletConnect + PK import**; separate “watch-only address” not required — executor address always from WC or PK.

#### Mandatory warning on PK import (MVP)

- **Lawyer before launch** — advisable for public prod with real funds; **regardless**, UI **must** have a warning block (and “I have read” checkbox before submit).
- **Content (minimum):** importing a private key lets the server sign txs on behalf of the wallet; risk if server/secrets compromised; funds are not insured like bank deposits; user bears responsibility; recommend not keeping more than willing to lose.
- **Localization:** full **en** and **ru** strings in i18n (`settings.pkWarning` or similar); legal wording can be refined with counsel without changing UX structure.

- **Where signing happens (MVP):**  
  - **Interactive:** sign on mint/rebalance/collect/close — explicit UI action (API/worker build tx; server signs after PK decrypt only for that request, no long-lived plaintext).  
  - **Background (worker) in MVP:** **read-only sync** only (no signing). **Auto rebalance/collect on schedule with PK on server — out of MVP** (separate product/legal decision). Full server-side automation remains a future threat-model item.

### 5.3 Cleanup policy on “disconnect wallet / sign out”

- **WC:** remove WC session, related `wallet_accounts`, clear connection flags; don’t delete position history (or mark read-only).
- **PK:** delete PK ciphertext, encryption refs (KMS/key id if any), session keys; **optionally** reset automation flags on positions (so worker doesn’t break).

Document in internal `SECURITY.md` for the team.

---

## 6. Uniswap v3 domain and tx pipeline

### 6.1 Invariants

- **token0/token1:** lexicographic sort of **checksum hex addresses**.
- **Pool:** `getPool(token0, token1, fee)` via Factory from spec (contract registry §6.5).
- **Position NFT:** `NonfungiblePositionManager`; discover — enumerate via `balanceOf` + `tokenOfOwnerByIndex` **or** subgraph (out of MVP — don’t use) — MVP relies on on-chain enumeration (mind RPC limits).

### 6.2 Operations (single pipeline)

Extract to `packages/domain` + `apps/api` as `TxPlanner`:

| Operation | Steps (simplified) |
|-----------|-------------------|
| **Sync** | Read NPM `positions(tokenId)`, pool `slot0`, `liquidity`; fees — `tokensOwed` from position + pricing; update DB. |
| **Create + mint** | Pick fee/ticks → **approve** ERC-20 if needed → `mint` on NPM (multicall optional). |
| **Prepare / swap** | Quote via **QuoterV2** → `exactInputSingle`/`exactOutput` via SwapRouter02 with deadline and slippage; WETH as ETH via `refundETH`/`unwrapWETH9` if needed. |
| **Rebalance (manual)** | `decreaseLiquidity` + `collect` + `burn` on full exit → swap per plan → `mint` new position; **atomic batch** where possible (`multicall` NPM) or clear sequence with partial failure handling. |
| **Collect** | `collect` on NPM. |
| **Close** | `decreaseLiquidity` → `collect` → `burn` (as in Uniswap v3 guides). |

**Slippage, deadline, min amounts:** configurable from profile/form; conservative defaults.

### 6.3 Create form (§4 spec)

- **Relative** tick mode: `tickLower = floorTick - offsetDown`, `tickUpper = floorTick + offsetUp` aligned to `tickSpacing` for fee tier.
- **Absolute** tick mode: validate spacing multiples.
- **Product defaults:** WETH/USDC pair, fee **500**, offsets around current pool tick — constants in `packages/domain/constants.ts` (e.g. ±N spacings), revisit for UX.

### 6.4 “Ideal” stable share

- Compute from v3 geometry (asset mix in range at current price) — pure functions + unit tests (acceptance: “critical math”).
- Rebalance pre-mint swap should support two modes:
  - **`heuristic` (default):** tick-share split (`ticksBelow / (ticksBelow + ticksAbove)`) for low RPC overhead.
  - **`exact` (optional):** binary-search `amountIn` with QuoterV2 to reduce residual imbalance and dust.
- Before emitting mint calldata, re-check feasibility with conservative post-swap balances and set non-zero `amount0Min/amount1Min` from a configured slippage budget.

---

## 7. API (draft contract)

Endpoint groups (**REST** — locked):

- `POST /auth/telegram` — exchange initData for session
- `GET/PATCH /me` — profile (`uiDefaultChainId`, locale, `utilizationPercent`, wallet flags)
- `GET/POST/DELETE /wallet/wc` — start/save/remove WC
- `POST /wallet/pk` — import PK (TLS only, rate limit, encrypt with `PK_ENCRYPTION_KEY`) + **never** return key
- `GET /positions` — list from DB + optional `?sync=true` job trigger
- `POST /positions/discover` — scan address (watch or executor)
- `POST /positions` — create draft + enqueue prepare/mint or synchronous flow with explicit step
- `GET/PATCH /positions/:id` — details, metadata, automation policy
- `POST /positions/:id/sync|rebalance|collect|close` — enqueue job or return calldata for WC
- `POST /tx/notify` (optional) — client reports `txHash` after client-side WC broadcast; **not** required to accept raw signed tx in MVP if §0.1A chosen

All mutations — **idempotency-key** header for duplicate protection on bad network.

---

## 8. Database (entities)

Minimum tables:

- `users` — `telegram_id` unique, timestamps
- `sessions` / `refresh_tokens` — if JWT with rotation
- `profiles` — `user_id`, `ui_default_chain_id`, `locale`, `utilization_percent` (portfolio pricing field not required in MVP)
- `wallets` — `user_id`, `mode` (wc|pk), `executor_address`, encrypted blob, `wc_session_ref`, `created_at`, `revoked_at`
- `watch_addresses` — **not needed in MVP** without “third-party read-only address” mode (§0)
- `positions` — fields from §3.2 spec + `label`, automation JSON, `nft_token_id`, `pool_address` cache
- `jobs` — type, `position_id`, `next_run`, interval, status, `attempts`, `last_error`, `idempotency`
- `job_runs` / `audit_log` — observability and investigations
- `token_registry` — may **not** duplicate: static JSON in repo + version; optional table for hotfix without deploy

Indexes: `(user_id, chain_id, status)`, `jobs(next_run) where status = pending`.

---

## 9. Worker and queue (§5.4)

- **No Redis:** queue = **PostgreSQL table** + worker process; §9.1. **With Redis:** classic **BullMQ** — pick one at implementation time.
- **Scheduler:** worker loop every N seconds **claims** from `jobs` (§9.1) **or** cron hits HTTP “tick” on worker; with Bull — separate consumer.
- **Job types (MVP):** only `sync` for background automation. `rebalance` / `collect` — optionally in queue for **manual** enqueue from API, **not** cron auto-sign in MVP.
- **Idempotency:** check on-chain state before sending tx; after tx — `tx_hash` + receipt status.
- **Errors:** exponential backoff; after `max_attempts` — `dead_letter` + alert; **gas ceiling** per chain in config.

### 9.1 PostgreSQL queue (no Redis)

**Idea:** single **`jobs`** table (§8); worker **atomically claims** next row so multiple instances don’t process the same job.

**Minimum fields:** `id`, `type`, `position_id` (FK), `status` (`pending` | `running` | `completed` | `failed` | `dead`), `run_after` (when runnable), `attempts`, `max_attempts`, `last_error`, `payload` (jsonb, optional), `created_at` / `updated_at`. Optional: `locked_at`, `locked_by` (worker id).

**Claim pattern (`FOR UPDATE SKIP LOCKED`):** in a transaction select `WHERE status = 'pending' AND run_after <= now() ORDER BY run_after LIMIT k FOR UPDATE SKIP LOCKED`, set `running`, commit, process outside transaction (RPC/sync), then `completed` or on error bump `attempts`, set `run_after = now() + backoff`, back to `pending` or `dead` if over `max_attempts`.

**Indexes:** partial index on `(run_after)` where `status = 'pending'` (or equivalent) for fast selection.

**Retry scheduling:** `run_after` + interval from position policy; on success — next `run_after = now() + interval` for periodic sync.

**vs BullMQ:** no built-in UI/retries — you implement backoff and dead-letter; **one** dependency (Postgres), simpler free deploy.

### 9.2 Where worker code lives and runs

**MVP decision (locked): “worker on API” — single Node process**

- After Fastify starts, **`setInterval`** (or equivalent) every **N seconds** — claim and run jobs from Postgres (§9.1). On **sleeping** hosting (common free tier) timer **doesn’t run** while asleep — **§0.2.2**, **cron → `/internal/worker/tick`** as main prod path. No second deploy **required**.
- **Pros:** minimal cost/complexity; one `DATABASE_URL`.
- **Cons:** background work shares CPU/RAM with HTTP; process restart resets timer (jobs stay in DB); **horizontal** scaling of multiple API replicas needs care — `SKIP LOCKED` lets instances take different rows; MVP usually **one** replica.
- **Code:** e.g. `packages/jobs` or `apps/api/src/worker/poll.ts`, imported from `apps/api` on `listen()`.

**Optional later: separate `apps/worker` process**

- Second binary with same poll code — isolation, separate limits, or workers without web server.
- **Deploy:** second Compose service / second PaaS process; with BullMQ — also Redis.

**Alternative without `setInterval` on constrained hosting:** external **cron** → `POST /internal/worker/tick` (one pass per request); protect with header secret.

### 9.3 Auto-rebalance saga (`rebalance` jobs)

- **Stages:** `exit` (full liquidity removal via `decreaseLiquidity` + `collect`, or collect-only when liquidity is already zero but tokens remain owed on the NFT) then `tail` (optional pre-mint swap + approvals + `mint`). The worker persists progress in `jobs.payload.rebalanceSaga` (`version`, `stage`, `txHashes`).
- **Chain sync before planning:** each rebalance attempt runs `syncPositionFromChain` first so `syncSnapshot` matches live NPM/pool state.
- **Tail inputs:** swap/mint planning uses **wallet ERC-20 balances** after exit (not stale snapshot principals).
- **Mint receipt:** after a successful mint tx, the worker parses the new NPM token id from ERC721 `Transfer` logs, updates `positions.nft_token_id`, and re-syncs.
- **Retries:** retryable failures bump `attempts`, set `run_after` via exponential backoff (`WORKER_RETRY_BACKOFF_*`), and classify errors (`apps/api/src/worker/jobRetry.ts`). Fatal configuration errors (missing snapshot, wallet mismatch, etc.) mark the job `failed` without backoff loops.
- **Gas:** optional EIP-1559 caps (`WORKER_MAX_*_GWEI`) and per-attempt bump (`WORKER_GAS_BUMP_BPS_PER_ATTEMPT`) in `apps/api/src/worker/txGas.ts`; exceeding max fee aborts the send with a retryable `gas_fee_above_cap` message.

---

## 10. RPC and configuration

- Config: `RPC_URL_1`, `RPC_URL_8453`, ... + **required** fallback lists (§0.3 for free public).
- **Rate limiting** outgoing RPC (connection pool, per-chain semaphore), backoff on 429/5xx.
- Cache: slot0/tick short TTL for UI (optional Redis).

### 10.1 RPC vs no USD — don’t confuse

- **JSON-RPC to EVM nodes** is needed for all on-chain: NPM/pool, `eth_getBalance` (native in header), `eth_call` for token balances/allowance, discover/sync, worker, calldata prep (Quoter, etc.). **Dropping USD portfolio does not remove RPC need.**
- **Price APIs** (CoinGecko, etc.) are separate HTTPS services for rates; **not used in MVP** (§11).
- **Free public** RPC in §0.3 is about **budget and node access class** (rate limits, instability), not USD; paid dedicated RPC reduces outages but same connection type (JSON-RPC).

---

## 11. Header and balance (MVP decision)

**Decision:** **no USD portfolio valuation**; external price APIs **not used**.

- Global header: **native balance** only for the account on **selected UI chain** (ETH on Ethereum/Base/Optimism/Arbitrum, MATIC on Polygon) — format per `chainId` from spec symbol registry.
- **Do not aggregate** ERC-20 balances in header (simplification vs original “USD portfolio”); raw token balances for pool ops stay on **position / create** screens where needed, not as “portfolio”.

**Profile/DB:** fields like `portfolio_price_source` **not required** in MVP; omit from schema or reserve for later.

**Backlog (post-MVP):** optional USD line or “partial valuation” — separate feature, doesn’t block this plan.

---

## 12. Front-end — routes and state (§3.4)

| Route | Purpose |
|-------|---------|
| `/` | redirect `/positions` |
| `/positions` | list, Refresh (disabled without monitoring address), New |
| `/positions/new` | create+mint form |
| `/positions/:id` | detail, sync/save/rebalance/collect/close |
| `/settings` | WC/PK, watch address, language, disconnect |

**Global layout:** header with logo → `/positions`, nav Positions | Settings, executor block, **native balance only** for selected UI chain (§11), UI chain selector (default 8453).

**State:** TanStack Query for server state; Telegram context (`initDataUnsafe.user`); wallet provider (WC session / “pk connected” flag from server).

---

## 13. Localization

- `i18next` + `react-i18next`; keys per screen: `positions.list`, `positions.new`, `position.detail`, `settings`, `header`, `errors`.
- Minimum **en**, **ru**; structure as primary languages — copy `en` and fill gradually.

---

## 14. Observability and deploy (§7)

- Structured JSON logs (pino), `request_id`, `user_id` hash, `chain_id`, `job_id`.
- Metrics: Prometheus endpoint — job success/fail counters, RPC latency, tx confirm time.
- Alerts: worker error rate, RPC 429/5xx.
- **Docker Compose (example):** `api` (with embedded poller), `postgres`, optional `web` (nginx); `redis` and separate `worker` only if leaving §9.2 scheme.
- Migrations at CI/CD start; secrets from env (including `PK_ENCRYPTION_KEY`; KMS later — §5.2).

---

## 15. Testing (§7)

- Unit: Telegram HMAC validation (golden vectors), tick math, liquidity helpers, token ordering.
- Integration: API with testcontainers **Postgres** (+ Redis only if BullMQ remains); mock RPC (optional anvil fork mainnet for late phase).
- E2E: smoke Cypress/Playwright for web (no Telegram — mock initData).

---

## 16. MVP acceptance criteria — traceability

| Spec criterion | How we satisfy |
|----------------|----------------|
| Entry only via valid initData | §4 + HMAC tests |
| Sync on 5 chains | All chainIds from spec from first release; **mainnet runs** (careful with amounts); RPC config |
| Create with correct token0/1 and fee | TxPlanner + ordering unit tests |
| Rebalance/collect/close with WC or PK | Two signing adapters + manual testnet run |
| WC/PK per §5.3, PK not plaintext | Encrypt with `PK_ENCRYPTION_KEY`; KMS roadmap before large prod — §5.2 |
| Worker: scheduled sync | `jobs` table + poll from API (`setInterval`, §9.2) + position policy |
| UI routes §3.4 | Router + base screens |

---

## 17. Delivery phases (locked macro order)

**Macro order (decision):** (1) **TMA UI/UX template** first; (2) **API functionality** (and related domain/DB); (3) **worker and Cron** last. Below — detail inside phases; phase 2 step numbers keep “read-only first, then write”.

### Phase 1 — TMA UI/UX template

- **Goal:** Mini App shell in Telegram WebView: theme (`themeParams`), safe area, typography and spacing, navigation for **all §3.4 routes** with placeholders and predictable screen hierarchy.
- **Data:** mocks (local JSON, MSW, or static props) for lists/details; real API **not required** in this phase.
- **Include early:** **i18n** skeleton (en/ru); in settings — **layout for PK import warning** (§5.2 copy can ship before backend).
- **Infra:** minimal monorepo with `apps/web` (optional shared `packages/*` for types); full Docker/CI/`apps/api` can start in phase 2. **In parallel:** **@arus_pool_bot + BotFather + HTTPS** checklist (§0.2) for early Telegram checks — when UI is ready.

### Phase 2 — API and domain logic

1. **Technical bootstrap:** monorepo `apps/api`, Docker, **`.env.example`**, CI, DB schema, Telegram auth (initData + mock for tests).
2. **Registry + read-only:** token registry, RPC client, position sync by address, wire screens to real data.
3. **Write path:** calldata + WC broadcast; then PK import + server signing + **mandatory disclaimer** wired with UI.
4. **Create + swap prepare:** Quoter + Router, approvals pipeline.
5. **Rebalance / close / collect** — multi-step flows and tests.
6. **Hardening as you go:** limits, PK threats, observability for critical paths.

### Phase 3 — Worker (Cron) — last

- `jobs` table, position automation policy, **`POST /internal/worker/tick`** and queue handling in API process (§9.2).
- **Render Cron Job** for tick (don’t rely on free tier sleep).
- MVP worker runs **scheduled sync** only; when policy fires (including rebalance thresholds) — **outgoing notifications** via Bot API (§5.1, §19.1); on-chain execution **manual** in UI (WC/PK). Auto-sign rebalance in worker — out of MVP.
- Final pass: acceptance tests, metrics, alerts (§14–§15).

---

## 18. Risks and out of MVP

- **Free public RPC** — §0.3; frequent failures and slow discover; fallback and honest UI errors required.
- **Mainnet by default** — financial risk on mistakes; small amounts, contract tests, clear UI limits.
- **No bot/domain at start** — e2e in Telegram only after §0.2; doesn’t block unit/integration API tests.
- **Pricing** — **not used** in MVP (§11); external price APIs not connected.
- **Auto-rebalance** without PK — notifications only; product copy in UI.
- **PK storage regulation** — legal disclaimer in settings (outside architecture code, but launch checklist).

---

## 19. Open topics and locked decisions

Below — items **not fully closed** by discussion; estimates, order, and acceptance may depend on answers.

**Locked:** **Product name ARUS**; **Telegram bot** [**@arus_pool_bot**](https://t.me/arus_pool_bot). **Development order:** TMA UI/UX template → API → worker (Cron) — §17; **Fastify**; PK — **`PK_ENCRYPTION_KEY` + KMS roadmap** (§5.2); **mandatory disclaimer** on PK import in UI (§5.2); queue — **PostgreSQL**, **no Redis in MVP**; background — **same process** as API + **`/internal/worker/tick`** and **Render Cron Job** (§9.2, §0.2.2); watch-only — **no**; portfolio — **native only**; **deploy:** **GitHub** monorepo + **Render** (Static Site `apps/web` + Web Service `apps/api` + Postgres + Cron) — §3.1; DB alternative — **Neon** / **Supabase**; **5 chains** from release; **mainnet**; **REST**; **Telegram:** TMA + pushes (§5.1, §19.1); WC rebalance — **manual**; **accounts owned by solo developer**.

| Topic | Why it matters | Options / notes |
|-------|----------------|-----------------|
| **Access owners** | — | **Solo developer** owns **Render**, **GitHub**, **WalletConnect Cloud**, [**@arus_pool_bot**](https://t.me/arus_pool_bot) (BotFather), **DNS** if needed; secrets — **GitHub Secrets** / Render env |
| **Jurisdiction / ToS for PK** | Public prod | Lawyer — advisable before large prod; **warning copy in UI** — **required in MVP** (§5.2) |

**First release ops:** **GitHub Actions**, secrets in **Render** / GitHub, verify **Cron Job** → `worker/tick`, logs.

**Recommendation:** lock **owners** before integrations start; legal review — before public prod with PK.

### 19.1 Telegram notifications (detail)

- Same **`TELEGRAM_BOT_TOKEN`** for `initData` verification and **outgoing** Bot API calls (separate module/client, rate limit).
- To DM users, need allowed channel (usually user pressed **Start** or interacted); store `telegram_chat_id` in profile on first contact.
- “Rebalance needed” notification: short state + “Open app” button / Mini App link.
