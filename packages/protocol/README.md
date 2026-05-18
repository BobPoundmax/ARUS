# @arus/protocol

`ArusRebalanceDelegate` — on-chain delegation for WalletConnect auto-rebalance.

## Build & test

`npm run build` in this workspace is a **no-op** (CI/Render do not install Foundry). For Solidity:

Requires [Foundry](https://book.getfoundry.sh/getting-started/installation).

```bash
cd packages/protocol
forge install foundry-rs/forge-std
npm run build:solidity
forge test
```

## Deploy (Base)

Set `NPM_ADDRESS`, `SWAP_ROUTER_ADDRESS`, `RELAYER_ADDRESS`, `RPC_URL_8453`, and deployer key (`PRIVATE_KEY` or ledger).

```bash
forge script script/Deploy.s.sol:DeployArusRebalanceDelegate --rpc-url $RPC_URL_8453 --broadcast
```

Record the deployed address in `REBALANCE_DELEGATE_ADDRESS_8453` and `packages/contracts` registry.
