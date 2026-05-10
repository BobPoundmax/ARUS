import { parseGwei } from "viem";
import type { PublicClient } from "viem";
import type { Env } from "../lib/env.js";

/**
 * EIP-1559 fee hints with optional per-attempt bump and max fee cap (worker sends txs below cap only).
 */
export async function resolveTxFees(
  publicClient: PublicClient,
  env: Env,
  attempt: number,
): Promise<{ maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }> {
  let fees;
  try {
    fees = await publicClient.estimateFeesPerGas();
  } catch {
    return {};
  }

  let maxFeePerGas = fees.maxFeePerGas;
  let maxPriorityFeePerGas = fees.maxPriorityFeePerGas;
  if (maxFeePerGas === undefined || maxPriorityFeePerGas === undefined) {
    return {};
  }

  const bumpBps = env.WORKER_GAS_BUMP_BPS_PER_ATTEMPT * Math.min(Math.max(attempt, 0), 10);
  const mult = 10000n + BigInt(bumpBps);
  maxFeePerGas = (maxFeePerGas * mult) / 10000n;
  maxPriorityFeePerGas = (maxPriorityFeePerGas * mult) / 10000n;

  if (env.WORKER_MAX_PRIORITY_FEE_PER_GAS_GWEI) {
    const prioCap = parseGwei(env.WORKER_MAX_PRIORITY_FEE_PER_GAS_GWEI);
    if (maxPriorityFeePerGas > prioCap) {
      maxPriorityFeePerGas = prioCap;
    }
  }

  if (env.WORKER_MAX_FEE_PER_GAS_GWEI) {
    const cap = parseGwei(env.WORKER_MAX_FEE_PER_GAS_GWEI);
    if (maxFeePerGas > cap) {
      throw new Error(`gas_fee_above_cap:proposed=${maxFeePerGas.toString()} wei cap=${cap.toString()} wei`);
    }
  }

  return { maxFeePerGas, maxPriorityFeePerGas };
}
