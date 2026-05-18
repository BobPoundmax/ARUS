# Security notes (ARUS)

Internal reference for the team. Not legal advice.

## Wallet modes

| Mode | Signing | Custodial risk |
|------|---------|----------------|
| WalletConnect (WC) | User signs each interactive tx; auto-rebalance uses **on-chain delegation** | No user PK on server |
| Private key (PK) | Server decrypts PK for interactive + worker rebalance | High if DB + `PK_ENCRYPTION_KEY` leak |

Prefer WC + delegation for production users. PK is for power users / staging only.

## WC auto-rebalance delegation

### What the user grants

1. `ERC20.approve(ArusRebalanceDelegate, maxSpend0/1)` — caps derived as **4× total position value** in each pool token (principal from sync snapshot; fees excluded). See `@arus/domain` `computeDelegationSpendCaps`.
2. `NPM.setApprovalForAll(delegate, true)` — delegate may operate NPM on behalf of the user.

### What the delegate contract enforces

- Only the configured **relayer** address may call `rebalance` / `fundFromUser`.
- Call targets are limited to NPM, SwapRouter02, and the two pool tokens.
- Cumulative spend per token is tracked against `maxSpend0` / `maxSpend1`.
- Only the **registered** `nftTokenId` may be rebalanced; `rotateTokenId` updates the record after mint.

### What ARUS still cannot do (within design)

- Move funds beyond approved caps.
- Operate NPM positions that were not registered in an active delegation row.
- Sign arbitrary transactions from the user’s EOA without PK.

### Residual risks

- **Contract bugs** — mitigated by audit before mainnet with material TVL.
- **Compromised relayer** — can trigger rebalances within user grants until revoke; cannot exceed on-chain caps.
- **Compromised API** — can enqueue rebalance jobs only when user already granted delegation and enabled auto-rebalance.
- **`setApprovalForAll` breadth** — contract must reject unregistered `tokenId`s (implemented). User should revoke NPM operator approval when disabling auto-rebalance.

### Revocation

1. Disable auto-rebalance in the app (revokes DB row + on-chain `revokeDelegation` via relayer when configured).
2. In wallet: set NPM `setApprovalForAll(delegate, false)` and zero ERC20 allowances to the delegate address.

## Secrets

- `REBALANCE_RELAYER_PRIVATE_KEY` — hot wallet; fund with minimal gas on each chain; rotate if leaked.
- `PK_ENCRYPTION_KEY` — see `docs/PLAN.md` §5.2 (KMS roadmap).
- Never log private keys, full session blobs, or signed raw txs.

## Before public mainnet with delegation

- [ ] Professional audit of `packages/protocol/src/ArusRebalanceDelegate.sol`
- [ ] Deploy delegate per chain; set `REBALANCE_DELEGATE_ADDRESS_*` in API env
- [ ] Update `docs/LEGAL.md` user-facing disclosure
