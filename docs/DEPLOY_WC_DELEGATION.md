# Deploy WC auto-rebalance delegate (per chain)

Operational checklist for `ArusRebalanceDelegate` on each EVM network you support.

## Two steps to enable WC auto-rebalance on a chain

1. **Deploy** the contract and set `REBALANCE_DELEGATE_ADDRESS_<chainId>` on the API.
2. **Allowlist** the chain in `WC_AUTO_REBALANCE_CHAIN_IDS` (comma-separated). If a chain is not listed, WalletConnect users cannot enable auto-rebalance there (PK wallets are unaffected).

Example for Base after deploy:

```env
REBALANCE_DELEGATE_ADDRESS_8453=0xYourDelegate
WC_AUTO_REBALANCE_CHAIN_IDS=8453
REBALANCE_RELAYER_PRIVATE_KEY=0x...
```

Leave `WC_AUTO_REBALANCE_CHAIN_IDS` empty to keep WC auto-rebalance disabled on all networks (development stub).

## Env variables (all supported chains)

| Variable | Purpose |
|----------|---------|
| `REBALANCE_DELEGATE_ADDRESS_1` | Ethereum mainnet |
| `REBALANCE_DELEGATE_ADDRESS_8453` | Base |
| `REBALANCE_DELEGATE_ADDRESS_42161` | Arbitrum One |
| `REBALANCE_DELEGATE_ADDRESS_56` | BSC |
| `REBALANCE_DELEGATE_ADDRESS_137` | Polygon |
| `REBALANCE_DELEGATE_ADDRESS_143` | Monad |
| `REBALANCE_DELEGATE_ADDRESS_130` | Unichain |
| `REBALANCE_DELEGATE_ADDRESS_10` | OP Mainnet |
| `REBALANCE_DELEGATE_ADDRESS_196` | X Layer |
| `REBALANCE_DELEGATE_ADDRESS_100` | Gnosis |
| `REBALANCE_RELAYER_PRIVATE_KEY` | Relayer EOA (gas + contract calls) |
| `WC_AUTO_REBALANCE_CHAIN_IDS` | WC allowlist, e.g. `8453` or `8453,42161` |

Templates: [`packages/contracts/deployed/`](../packages/contracts/deployed/).

## Deploy (Foundry)

Per chain, use NPM and SwapRouter02 from [`packages/contracts/src/uniswapV3.ts`](../packages/contracts/src/uniswapV3.ts) (or DB `networks` table).

```bash
cd packages/protocol
export NPM_ADDRESS=...
export SWAP_ROUTER_ADDRESS=...
export RELAYER_ADDRESS=0xYourRelayerEoa
export PRIVATE_KEY=0xDeployerKey
export RPC_URL_<chainId>=https://...
forge script script/Deploy.s.sol:DeployArusRebalanceDelegate --rpc-url "$RPC_URL_8453" --broadcast
```

Base quick start: [`packages/protocol/scripts/deploy-base.ps1`](../packages/protocol/scripts/deploy-base.ps1).

## Database and worker

- `RUN_MIGRATIONS=1` or `position_delegations` migration applied.
- Cron → `POST /internal/worker/tick` with `INTERNAL_WORKER_SECRET`.
- Fund relayer with native gas on each chain you enable.
- WC gas is debited from user `USD_CREDIT` (Uniswap pool native/USD rates) — see [RENDER_CRON.md](RENDER_CRON.md).

## Smoke test

See [SMOKE_WC_DELEGATION_BASE.md](SMOKE_WC_DELEGATION_BASE.md) (Base-specific; same flow on other chains after allowlist).

## API errors

| Error | Cause |
|-------|--------|
| `wc_auto_rebalance_unavailable` | Chain not in `WC_AUTO_REBALANCE_CHAIN_IDS` (WC blocked) |
| `delegation_not_deployed_on_chain` | Chain allowlisted but no `REBALANCE_DELEGATE_ADDRESS_<id>` |
| `auto_rebalance_requires_delegation_or_pk` | Enable without delegation (WC) or PK |
| `insufficient_credit_for_gas` | USD credit below estimated relayer gas |

## Legacy doc

Base-only notes remain in [DEPLOY_WC_DELEGATION_BASE.md](DEPLOY_WC_DELEGATION_BASE.md).
