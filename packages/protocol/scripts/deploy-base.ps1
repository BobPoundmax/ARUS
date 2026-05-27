# Deploy ArusRebalanceDelegate on Base (8453).
# Requires: forge, DEPLOYER_PRIVATE_KEY, RELAYER_ADDRESS; optional RPC_URL_8453 (comma-separated OK — uses first URL).
# Usage (repo root): .\packages\protocol\scripts\deploy-base.ps1

$ErrorActionPreference = "Stop"
$ProtocolDir = Split-Path $PSScriptRoot -Parent
Set-Location $ProtocolDir

if (-not (Get-Command forge -ErrorAction SilentlyContinue)) {
  Write-Error "Foundry (forge) not found. Install from https://book.getfoundry.sh/"
}

if (-not (Test-Path "lib\forge-std")) {
  forge install foundry-rs/forge-std
}

$env:NPM_ADDRESS = "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1"
$env:SWAP_ROUTER_ADDRESS = "0x2626664c2603336E57B271c5C0b26F421741e481"

if (-not $env:RELAYER_ADDRESS) {
  Write-Error "Set RELAYER_ADDRESS to your relayer EOA (from REBALANCE_RELAYER_PRIVATE_KEY)"
}
if (-not $env:DEPLOYER_PRIVATE_KEY) {
  Write-Error "Set DEPLOYER_PRIVATE_KEY to deployer wallet"
}
$rpcRaw = $env:RPC_URL_8453
$rpc = if ($rpcRaw) { ($rpcRaw -split ',')[0].Trim() } else { "https://mainnet.base.org" }
if (-not $rpc) {
  $rpc = "https://mainnet.base.org"
}

forge script script/Deploy.s.sol:DeployArusRebalanceDelegate `
  --rpc-url $rpc `
  --private-key $env:DEPLOYER_PRIVATE_KEY `
  --broadcast -vvv
Write-Host "Set REBALANCE_DELEGATE_ADDRESS_8453 to the deployed contract address in Render API env."
