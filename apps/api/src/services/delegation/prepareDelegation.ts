import { delegationCapsFromSyncSnapshot } from "@arus/domain";
import { encodeFunctionData, isAddress } from "viem";
import { getRebalanceDelegateAddressFromEnv } from "../../lib/delegationConfig.js";
import type { Env } from "../../lib/env.js";
import { encodeApproveCalldata } from "../uniswap/calldata.js";
import { npmAbi } from "../uniswap/abis.js";
import { getUniswapV3Addresses } from "../registry.js";
import { getTokenMetaForSync } from "../positionPerformanceService.js";

export type DelegationGrantCall = {
  chainId: number;
  to: `0x${string}`;
  data: `0x${string}`;
  value: string;
  kind: "erc20_approve" | "npm_operator";
};

export type PrepareDelegationResult = {
  delegateAddress: `0x${string}`;
  caps: {
    maxSpend0: string;
    maxSpend1: string;
    positionValueNum: string;
    positionValueDen: string;
    symbol0: string | null;
    symbol1: string | null;
  };
  grants: DelegationGrantCall[];
};

export function prepareDelegationGrants(args: {
  env: Env;
  chainId: number;
  executorAddress: `0x${string}`;
  syncSnapshot: Record<string, unknown>;
}): PrepareDelegationResult | { error: string } {
  const delegateAddress = getRebalanceDelegateAddressFromEnv(args.env, args.chainId);
  if (!delegateAddress || !isAddress(delegateAddress)) {
    return { error: "delegation_not_deployed_on_chain" };
  }

  const meta = getTokenMetaForSync(args.chainId, args.syncSnapshot);
  if (!meta) {
    return { error: "delegation_caps_unavailable" };
  }
  const caps = delegationCapsFromSyncSnapshot(args.syncSnapshot, meta);
  if (!caps) {
    return { error: "delegation_caps_unavailable" };
  }

  const token0 = String(args.syncSnapshot.token0 ?? "");
  const token1 = String(args.syncSnapshot.token1 ?? "");
  if (!isAddress(token0) || !isAddress(token1)) {
    return { error: "missing_pool_tokens" };
  }

  const { nonfungiblePositionManager } = getUniswapV3Addresses(args.chainId);
  const grants: DelegationGrantCall[] = [];

  const a0 = encodeApproveCalldata(token0, delegateAddress, caps.maxSpend0);
  grants.push({
    chainId: args.chainId,
    to: a0.to,
    data: a0.data,
    value: "0",
    kind: "erc20_approve",
  });

  const a1 = encodeApproveCalldata(token1, delegateAddress, caps.maxSpend1);
  grants.push({
    chainId: args.chainId,
    to: a1.to,
    data: a1.data,
    value: "0",
    kind: "erc20_approve",
  });

  const npmApprove = encodeFunctionData({
    abi: npmAbi,
    functionName: "setApprovalForAll",
    args: [delegateAddress, true],
  });
  grants.push({
    chainId: args.chainId,
    to: nonfungiblePositionManager,
    data: npmApprove,
    value: "0",
    kind: "npm_operator",
  });

  return {
    delegateAddress,
    caps: {
      maxSpend0: caps.maxSpend0.toString(),
      maxSpend1: caps.maxSpend1.toString(),
      positionValueNum: caps.positionValue.num.toString(),
      positionValueDen: caps.positionValue.den.toString(),
      symbol0: meta.symbol0,
      symbol1: meta.symbol1,
    },
    grants,
  };
}
