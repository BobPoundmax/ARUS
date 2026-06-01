import { decodeFunctionData, isAddressEqual, type Hex } from "viem";
import { getUniswapV3Addresses } from "../registry.js";
import { erc20Abi, npmAbi, swapRouter02Abi } from "./abis.js";

export type MintExecuteCall = {
  chainId: number;
  to: string;
  data: string;
  value: string;
};

export type ValidateMintExecuteResult = { ok: true } | { ok: false; error: string };

type UniswapAddresses = { swapRouter02: `0x${string}`; nonfungiblePositionManager: `0x${string}` };

function eqAddr(a: string, b: string): boolean {
  try {
    return isAddressEqual(a as `0x${string}`, b as `0x${string}`);
  } catch {
    return false;
  }
}

/**
 * PK-mode `/positions/mint/execute` signs arbitrary client-supplied calls with the
 * user's private key. Without validation it is an arbitrary-signing oracle: a compromised
 * session could drain the wallet (e.g. ERC20 transfer / approve to an attacker).
 *
 * We allow only the exact call shapes that `mint/prepare` emits, and pin every
 * spender/recipient to the user's own executor address:
 *   - ERC20 `approve(spender, value)` where spender ∈ {swapRouter02, NPM}
 *   - SwapRouter02 `exactInputSingle(...)` to the router with recipient == self
 *   - NPM `mint(...)` to the NonfungiblePositionManager with recipient == self
 * Every call must carry zero native value. Anything else is rejected.
 */
export function validateMintExecuteCalls(
  calls: MintExecuteCall[],
  args: {
    executorAddress: string;
    /** Resolver for per-chain Uniswap contract addresses (injectable for tests). */
    getAddresses?: (chainId: number) => UniswapAddresses;
  },
): ValidateMintExecuteResult {
  if (calls.length === 0) return { ok: false, error: "empty_calls" };
  const self = args.executorAddress;
  const resolve = args.getAddresses ?? getUniswapV3Addresses;

  for (const call of calls) {
    let value: bigint;
    try {
      value = BigInt(call.value);
    } catch {
      return { ok: false, error: "bad_call_value" };
    }
    if (value !== 0n) return { ok: false, error: "native_value_not_allowed" };

    let addrs: UniswapAddresses;
    try {
      addrs = resolve(call.chainId);
    } catch {
      return { ok: false, error: "unsupported_chain" };
    }
    const { swapRouter02, nonfungiblePositionManager } = addrs;

    const data = call.data as Hex;

    // ERC20 approve: spender must be a known Uniswap contract, never an arbitrary address.
    let approveDecoded: ReturnType<typeof decodeFunctionData> | null = null;
    try {
      approveDecoded = decodeFunctionData({ abi: erc20Abi, data });
    } catch {
      approveDecoded = null;
    }
    if (approveDecoded && approveDecoded.functionName === "approve") {
      const spender = approveDecoded.args[0] as string;
      if (!eqAddr(spender, swapRouter02) && !eqAddr(spender, nonfungiblePositionManager)) {
        return { ok: false, error: "approve_spender_not_allowed" };
      }
      continue;
    }

    // SwapRouter02 exactInputSingle: must target the router and pay out to self.
    let swapDecoded: ReturnType<typeof decodeFunctionData> | null = null;
    try {
      swapDecoded = decodeFunctionData({ abi: swapRouter02Abi, data });
    } catch {
      swapDecoded = null;
    }
    if (swapDecoded && swapDecoded.functionName === "exactInputSingle") {
      if (!eqAddr(call.to, swapRouter02)) return { ok: false, error: "swap_wrong_router" };
      const params = swapDecoded.args[0] as { recipient: string };
      if (!eqAddr(params.recipient, self)) return { ok: false, error: "swap_recipient_not_self" };
      continue;
    }

    // NPM mint: must target the position manager and mint to self.
    let npmDecoded: ReturnType<typeof decodeFunctionData> | null = null;
    try {
      npmDecoded = decodeFunctionData({ abi: npmAbi, data });
    } catch {
      npmDecoded = null;
    }
    if (npmDecoded && npmDecoded.functionName === "mint") {
      if (!eqAddr(call.to, nonfungiblePositionManager)) {
        return { ok: false, error: "mint_wrong_target" };
      }
      const params = npmDecoded.args[0] as { recipient: string };
      if (!eqAddr(params.recipient, self)) return { ok: false, error: "mint_recipient_not_self" };
      continue;
    }

    return { ok: false, error: "call_not_allowed" };
  }

  return { ok: true };
}
