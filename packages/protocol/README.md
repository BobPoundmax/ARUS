# @arus/protocol

`ArusRebalanceDelegate` — on-chain delegation for WalletConnect auto-rebalance.

## Build & test

Requires [Foundry](https://book.getfoundry.sh/getting-started/installation).

```bash
cd packages/protocol
forge install foundry-rs/forge-std --no-commit
forge test
```

## Deploy (Base)

Set `NPM_ADDRESS`, `SWAP_ROUTER_ADDRESS`, `RELAYER_ADDRESS`, `RPC_URL_8453`, and deployer key (`PRIVATE_KEY` or ledger).

```bash
forge script script/Deploy.s.sol:DeployArusRebalanceDelegate --rpc-url $RPC_URL_8453 --broadcast
```

Record the deployed address in `REBALANCE_DELEGATE_ADDRESS_8453` and `packages/contracts` registry.
