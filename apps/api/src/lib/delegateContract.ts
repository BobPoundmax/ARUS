import { parseAbi } from "viem";

export const arusRebalanceDelegateAbi = parseAbi([
  "function registerDelegation(address user, uint256 nftTokenId, address token0, address token1, uint24 fee, uint256 maxSpend0, uint256 maxSpend1) returns (uint256 delegationId)",
  "function revokeDelegation(uint256 delegationId)",
  "function rotateTokenId(uint256 delegationId, uint256 newTokenId)",
  "function fundFromUser(uint256 delegationId, address token, uint256 amount)",
  "function rebalance(uint256 delegationId, (address to, uint256 value, bytes data)[] calls)",
  "function verifyGrants(address user, address token0, address token1, uint256 maxSpend0, uint256 maxSpend1) view returns (bool)",
  "function nextDelegationId() view returns (uint256)",
  "function delegations(uint256 delegationId) view returns (address user, address token0, address token1, uint24 fee, uint256 nftTokenId, uint256 maxSpend0, uint256 maxSpend1, uint256 spent0, uint256 spent1, bool active)",
]);

export type DelegateCall = {
  to: `0x${string}`;
  value: bigint;
  data: `0x${string}`;
};
