# Smoke test: WC delegation auto-rebalance (Base)

Manual checklist after [deploy](DEPLOY_WC_DELEGATION_BASE.md).

## Preconditions

- API and web deployed with delegate env on Base
- `position_delegations` table exists
- Test wallet on **Base** with a small Uniswap v3 position (pair includes **USDC or USDT**)
- Telegram Mini App or local web + API

## 1. Connect WalletConnect

1. Open **Settings** → **WalletConnect** → connect.
2. Confirm `/me` returns `wallet.mode: "wc"` and `executorAddress`.

## 2. Sync position

1. Open **Positions** on Base (`chainId` 8453).
2. Discover / refresh so `automation.syncSnapshot` exists (amounts, sqrtPriceX96, tokens).

## 3. Enable auto-rebalance (delegation)

1. Toggle **Enable auto-rebalance** on the position.
2. Confirm dialog (4× caps explanation).
3. Sign **3** transactions in the wallet:
   - `approve` token0 → delegate
   - `approve` token1 → delegate
   - `setApprovalForAll` on NPM → delegate
4. UI should complete without `delegation_grants_missing`.

Verify API:

```http
GET /positions/{id}/delegation/prepare
```

returns `delegateAddress` and `grants` before signing; after signing:

```http
POST /positions/{id}/delegation/confirm
```

returns `{ ok: true, onChainDelegationId: "..." }`.

Check DB: one `position_delegations` row with `status = active` for that `position_id`.

## 4. Trigger worker

```bash
curl -sS -X POST "https://<api-host>/internal/worker/tick" \
  -H "X-Internal-Token: $INTERNAL_WORKER_SECRET"
```

Or wait for Render Cron.

## 5. Out-of-range rebalance

1. Use a position whose pool tick is **outside** configured range (or wait until market moves).
2. After sync job enqueues `rebalance`, worker should:
   - Use **relayer** address on Basescan (not user EOA) calling **delegate** contract
   - Complete rebalance or fail with clear `lastError` on job

3. If position mints new NFT, confirm `positions.nft_token_id` and delegation row updated.

## 6. Disable / revoke

1. Disable auto-rebalance in UI.
2. `DELETE /positions/{id}/delegation` should revoke DB row (and best-effort on-chain `revokeDelegation`).
3. Optionally revoke NPM operator and ERC20 allowances in wallet.

## 7. Gas billing (USD credit)

After a successful WC delegate rebalance:

1. `GET /billing/ledger` (or Billing page → **Recent activity**) shows `relayer_gas_rebalance` debit(s).
2. Each entry references `txHash` and `chainId` (8453); amount is negative USD credit.
3. `GET /me` → `billing.usdCreditBalance` decreased by gas cost at pool native/USD rate.

## Pass criteria

- [ ] Delegation confirm succeeds on Base
- [ ] `PATCH` auto-rebalance `enabled: true` succeeds with WC only (no PK)
- [ ] Worker does not log `wc_delegation_required` when delegation active
- [ ] Relayer-paid txs appear on delegate contract when rebalance runs
- [ ] `relayer_gas_rebalance` ledger debit after rebalance; balance updated on `/me`
