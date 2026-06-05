# Render Cron and auto-rebalance worker

## Endpoint

`POST /internal/worker/tick` on the API Web Service.

- Header: `X-Internal-Token: <INTERNAL_WORKER_SECRET>` (must match the API env var).
- Response: JSON `{ processed: number }` — number of jobs completed in that tick (sync and/or rebalance steps).

## Cron command checklist

1. URL: `https://<api-host>/internal/worker/tick` — no duplicated scheme.
2. Same `INTERNAL_WORKER_SECRET` on the Cron Job and the API service.
3. Unpause the Cron Job after deploy.

## What each tick does

0. **Subscription renewals** — For profiles with `subscription_expires_at <= now` and tier `club` or `unlimited`: auto-renew (debit USD_CREDIT + extend 31 days) when `subscription_auto_renew` is on and balance suffices; otherwise downgrade to **Free** and disable excess auto-rebalance positions (keep highest-volume slots only). See [`subscription.ts`](../apps/api/src/billing/subscription.ts).
1. **Native/USD rates** — Refresh `native_usd_rates` in Postgres for every chain that has an active auto-rebalance position (Uniswap v3 pool `slot0` via registry; see [`uniswapNativeUsdRate.ts`](../apps/api/src/billing/uniswapNativeUsdRate.ts)).
2. **Enqueue** — For every `active` position with `automation.autoRebalance.enabled === true`, insert a `pending` `sync` job if one is not already pending (deduped).
3. **Batch 1** — Run up to 20 pending jobs (any type, oldest `run_after` first): `sync` refreshes on-chain snapshot; if price is out of range beyond the buffer, enqueue a `pending` `rebalance` job (skipped when a rebalance job is already pending/running, billing credit is insufficient, or position value is below the deposit dust threshold).
4. **Batch 2** — Run up to 20 **rebalance-only** pending jobs so a rebalance created in batch 1 can execute in the same tick (no extra cron wait).

## Tail mint budget (position-scoped)

Auto-rebalance **does not** deploy the user’s entire wallet. The worker mints toward **exit proceeds** frozen at trigger time (`closeSyncSnapshot` on the active segment, or saga `exitProceeds` after exit txs). Wallet balances cap and scale that budget so tokens from other positions are not consumed. Pre-mint swap uses **exact** Quoter sizing in the worker (manual rebalance still respects `preMintSwapMode`).

## Auto-reinvest limitation

Auto-reinvest jobs require a **PK** wallet (`reinvest_pk_only`). WC/delegation wallets are not supported for reinvest in the worker.

## Auto-rebalance execution modes

| Wallet mode | Enable auto-rebalance | Who signs rebalance txs |
|-------------|----------------------|-------------------------|
| **PK** (imported key) | Allowed if PK wallet active | API worker decrypts PK and sends txs from user EOA |
| **WC** (WalletConnect) | Allowed after **delegation** on position | **Relayer** calls [`ArusRebalanceDelegate`](../../packages/protocol/src/ArusRebalanceDelegate.sol) on Base (see below) |

Enabling auto-rebalance:

- PK: no extra on-chain steps beyond toggling automation in the app.
- WC: only on chain IDs in `WC_AUTO_REBALANCE_CHAIN_IDS` (empty = disabled everywhere). User completes delegation grants (`GET/POST /positions/:id/delegation/*`) before `PATCH` with `autoRebalance.enabled: true`. Otherwise API returns `wc_auto_rebalance_unavailable` or `auto_rebalance_requires_delegation_or_pk`.

### WC delegation on Base (8453)

Required API env (Cron does not need these unless worker runs outside API):

- `REBALANCE_DELEGATE_ADDRESS_8453` — deployed delegate contract
- `REBALANCE_RELAYER_PRIVATE_KEY` — relayer EOA (pays gas, calls contract only)

**Gas billing (WC):** relayer still advances native ETH on-chain; after successful delegate txs the worker debits the user’s **USD_CREDIT** ledger (`relayer_gas_rebalance`) using the stored native/USD rate from Uniswap pool spot (WETH/USDC in registry). Rebalance is skipped if estimated gas cost exceeds balance (`insufficient_credit_for_gas`).

Deploy and smoke test: [DEPLOY_WC_DELEGATION_BASE.md](DEPLOY_WC_DELEGATION_BASE.md), [SMOKE_WC_DELEGATION_BASE.md](SMOKE_WC_DELEGATION_BASE.md).

Other chains: enable WC by deploy + `REBALANCE_DELEGATE_ADDRESS_<chainId>` + adding the chain to `WC_AUTO_REBALANCE_CHAIN_IDS` (see [DEPLOY_WC_DELEGATION.md](DEPLOY_WC_DELEGATION.md)).

## Related code

- Worker: [`apps/api/src/worker/runTick.ts`](../apps/api/src/worker/runTick.ts)
- Internal route: [`apps/api/src/server.ts`](../apps/api/src/server.ts) — `POST /internal/worker/tick`
- Policy: [`apps/api/src/lib/autoRebalancePolicy.ts`](../apps/api/src/lib/autoRebalancePolicy.ts) — `userCanAutoRebalance` (PK or active delegation)
