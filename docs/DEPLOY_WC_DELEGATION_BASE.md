# Deploy WC auto-rebalance delegate (Base only)

> Multi-chain env and WC allowlist: [DEPLOY_WC_DELEGATION.md](DEPLOY_WC_DELEGATION.md).

Operational checklist for **Base mainnet (`chainId` 8453)**. After deploy, add `8453` to `WC_AUTO_REBALANCE_CHAIN_IDS` to allow WalletConnect auto-rebalance on Base.

## Prerequisites

- [Foundry](https://book.getfoundry.sh/) installed locally
- Deployer wallet with ETH on Base (for contract deploy)
- Separate **relayer** EOA (can be created fresh); fund with ETH on Base for ongoing gas
- `DATABASE_URL` for production Postgres
- Render (or host) access to set API + Cron env vars

## 1. Database: `position_delegations`

Pick one:

**A. API startup (Render)** — set `RUN_MIGRATIONS=1` on deploy once; Drizzle runs [`0006_position_delegations.sql`](../apps/api/drizzle/0006_position_delegations.sql).

**B. Idempotent ensure** — runs on every API boot even if journal was skipped:

```bash
# from repo root
DATABASE_URL="postgres://..." npx tsx apps/api/scripts/ensure-position-delegations.ts
```

**C. Drizzle migrate**

```bash
npm run db:migrate -w @arus/api
```

## 2. Deploy `ArusRebalanceDelegate` on Base

Uniswap v3 addresses (Base):

| Param | Address |
|-------|---------|
| NPM | `0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1` |
| SwapRouter02 | `0x2626664c2603336E57B271c5C0b26F421741e481` |

### Relayer address

Derive from the key you will set as `REBALANCE_RELAYER_PRIVATE_KEY` (same address on all EVM chains):

```bash
cast wallet address --private-key $REBALANCE_RELAYER_PRIVATE_KEY
```

### Broadcast deploy

From repo root (PowerShell: see [`packages/protocol/scripts/deploy-base.ps1`](../packages/protocol/scripts/deploy-base.ps1)):

```bash
cd packages/protocol
forge install foundry-rs/forge-std
export NPM_ADDRESS=0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1
export SWAP_ROUTER_ADDRESS=0x2626664c2603336E57B271c5C0b26F421741e481
export RELAYER_ADDRESS=0xYourRelayerEoa
export PRIVATE_KEY=0xYourDeployerKey
# RPC_URL_8453 from .env or https://mainnet.base.org
forge script script/Deploy.s.sol:DeployArusRebalanceDelegate \
  --rpc-url "$RPC_URL_8453" \
  --broadcast \
  -vvv
```

Record the deployed contract address → `REBALANCE_DELEGATE_ADDRESS_8453`.

Optional: save to [`packages/contracts/deployed/delegate-base.json`](../packages/contracts/deployed/delegate-base.json) (template in repo).

## 3. Render / API environment

Set on **API Web Service** and ensure **Cron Job** can reach the same API (Cron does not need delegate env vars unless you run worker elsewhere).

| Variable | Value |
|----------|--------|
| `REBALANCE_DELEGATE_ADDRESS_8453` | Deployed delegate contract |
| `REBALANCE_RELAYER_PRIVATE_KEY` | Relayer hot key (hex, no `0x` or with — be consistent with viem) |
| `VITE_WALLETCONNECT_PROJECT_ID` | Web static build (WalletConnect) |
| `INTERNAL_WORKER_SECRET` | Cron header token |
| `RUN_MIGRATIONS` | `1` on first deploy after this release, then optional `0` |

Fund **relayer** with Base ETH (each auto-rebalance uses several transactions). Users are charged back in **USD_CREDIT** from the internal ledger using native/USD rates refreshed each worker tick (see [`docs/RENDER_CRON.md`](RENDER_CRON.md)).

Security: see [`docs/SECURITY.md`](SECURITY.md). Do not commit keys to git.

## 4. Smoke test (Base)

See [`docs/SMOKE_WC_DELEGATION_BASE.md`](SMOKE_WC_DELEGATION_BASE.md).

## Troubleshooting

| Error | Cause |
|-------|--------|
| `delegation_not_deployed_on_chain` | Missing or zero `REBALANCE_DELEGATE_ADDRESS_8453` |
| `relayer_not_configured` | Missing `REBALANCE_RELAYER_PRIVATE_KEY` |
| `delegation_grants_missing` | User did not complete WC approve / NPM operator txs |
| `delegation_caps_unavailable` | Pool has no USDC/USDT leg |
| `wc_delegation_required` | Auto enabled without successful `delegation/confirm` |
| `wc_wallet_required` | User connected via PK, not WC |
| `insufficient_credit_for_gas` | USD credit below estimated relayer gas for WC rebalance |
| `native_usd_rate_unavailable` / `native_usd_rate_stale` | No fresh native/USD rate in DB for position chain |

## Scope

- **Base positions + WC wallet:** delegate auto-rebalance after steps above.
- **Other chains + WC:** not supported until you deploy delegate there and add env.
- **PK wallet:** background rebalance unchanged (no delegate).
