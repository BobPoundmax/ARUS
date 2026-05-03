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

1. **Enqueue** — For every `active` position with `automation.autoRebalance.enabled === true`, insert a `pending` `sync` job if one is not already pending (deduped).
2. **Batch 1** — Run up to 20 pending jobs (any type): `sync` refreshes on-chain snapshot; if price is out of range beyond the buffer, enqueue a `pending` `rebalance` job.
3. **Batch 2** — Run up to 20 **rebalance-only** pending jobs so a rebalance created in batch 1 can execute in the same tick (no extra cron wait).

Auto-rebalance execution requires a **PK wallet** (encrypted key in DB). WC-only users cannot enable auto-rebalance (`PATCH /positions/:id` returns `auto_rebalance_requires_pk_wallet`).

## Related code

- Worker: `apps/api/src/worker/runTick.ts`
- Internal route: `apps/api/src/server.ts` — `POST /internal/worker/tick`
- PK gate for enabling automation: `apps/api/src/lib/autoRebalancePolicy.ts`
