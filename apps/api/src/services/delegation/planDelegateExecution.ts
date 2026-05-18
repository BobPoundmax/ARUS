import { decodeFunctionData, type Hex } from "viem";
import { erc20Abi, swapRouter02Abi } from "../uniswap/abis.js";
import type { RebalanceEncodedCall } from "../uniswap/rebalanceCalls.js";
import type { DelegateCall } from "../../lib/delegateContract.js";

const APPROVE_SELECTOR = "0x095ea7b3";

export type DelegateExecutionPlan = {
  fundFromUser: { token: `0x${string}`; amount: bigint }[];
  calls: DelegateCall[];
};

function isApproveCalldata(data: Hex): boolean {
  return data.length >= 10 && data.slice(0, 10).toLowerCase() === APPROVE_SELECTOR;
}

/**
 * Strip ERC20 approve txs; schedule fundFromUser pulls for those amounts and swap amountIn.
 */
export function planDelegateExecution(calls: RebalanceEncodedCall[]): DelegateExecutionPlan {
  const fundFromUser: { token: `0x${string}`; amount: bigint }[] = [];
  const exec: DelegateCall[] = [];

  for (const call of calls) {
    if (isApproveCalldata(call.data)) {
      try {
        const decoded = decodeFunctionData({ abi: erc20Abi, data: call.data });
        if (decoded.functionName === "approve") {
          const amount = decoded.args[1] as bigint;
          if (amount > 0n) {
            fundFromUser.push({ token: call.to, amount });
          }
        }
      } catch {
        /* skip malformed */
      }
      continue;
    }

    try {
      const decoded = decodeFunctionData({
        abi: swapRouter02Abi,
        data: call.data,
      });
      if (decoded.functionName === "exactInputSingle") {
        const args = decoded.args[0] as { tokenIn: `0x${string}`; amountIn: bigint };
        if (args.amountIn > 0n) {
          fundFromUser.push({ token: args.tokenIn, amount: args.amountIn });
        }
      }
    } catch {
      /* not router */
    }

    exec.push({ to: call.to, value: call.value, data: call.data });
  }

  return { fundFromUser, calls: exec };
}
