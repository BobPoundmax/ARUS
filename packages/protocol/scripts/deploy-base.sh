#!/usr/bin/env bash
# Deploy ArusRebalanceDelegate on Base (8453).
set -euo pipefail
cd "$(dirname "$0")/.."
if ! command -v forge >/dev/null 2>&1; then
  echo "Install Foundry: https://book.getfoundry.sh/" >&2
  exit 1
fi
[[ -d lib/forge-std ]] || forge install foundry-rs/forge-std
export NPM_ADDRESS="${NPM_ADDRESS:-0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1}"
export SWAP_ROUTER_ADDRESS="${SWAP_ROUTER_ADDRESS:-0x2626664c2603336E57B271c5C0b26F421741e481}"
: "${RELAYER_ADDRESS:?Set RELAYER_ADDRESS (relayer EOA)}"
: "${PRIVATE_KEY:?Set PRIVATE_KEY (deployer)}"
RPC="${RPC_URL_8453:-https://mainnet.base.org}"
forge script script/Deploy.s.sol:DeployArusRebalanceDelegate --rpc-url "$RPC" --broadcast -vvv
echo "Set REBALANCE_DELEGATE_ADDRESS_8453 on Render API to the deployed address."
