import { getAddress } from "viem";
import { nativeUsdPerUnitFromPoolSpot } from "@arus/domain";
import type { Db } from "../db/client.js";
import type { Env } from "../lib/env.js";
import { getPublicClient } from "../lib/rpc.js";
import { poolAbi } from "../services/uniswap/abis.js";
import {
  getFeesForPairSymbols,
  getPoolAddress,
  getTokenBySymbol,
  loadRegistry,
} from "../services/registry.js";
import {
  getNativeUsdQuoteConfig,
  isStableNativeConfig,
  type NativeUsdQuoteSource,
} from "./nativeUsdQuoteConfig.js";

export type UniswapNativeUsdReadResult = {
  usdPerNative: string;
  nativeSymbol: string;
  source: NativeUsdQuoteSource;
  poolAddress?: string;
  fee?: number;
};

export async function readUniswapUsdPerNative(
  db: Db,
  env: Env,
  chainId: number,
): Promise<UniswapNativeUsdReadResult | null> {
  const config = getNativeUsdQuoteConfig(chainId);
  if (!config) return null;

  if (isStableNativeConfig(config)) {
    return {
      usdPerNative: config.usdPerNative,
      nativeSymbol: config.nativeSymbol,
      source: "stable_native",
    };
  }

  await loadRegistry(db);
  const client = getPublicClient(chainId, env);
  if (!client) return null;

  const wrapped = getTokenBySymbol(chainId, config.wrappedSymbol);
  if (!wrapped) return null;

  for (const stableSym of config.stableSymbols) {
    const stable = getTokenBySymbol(chainId, stableSym);
    if (!stable) continue;

    const registryFees = getFeesForPairSymbols(chainId, config.wrappedSymbol, stableSym);
    const fees =
      registryFees.length > 0
        ? config.feePreference.filter((f) => registryFees.includes(f))
        : config.feePreference;
    const tryFees = fees.length > 0 ? fees : config.feePreference;

    for (const fee of tryFees) {
      const poolAddress = getPoolAddress(chainId, config.wrappedSymbol, stableSym, fee);
      if (!poolAddress) continue;

      try {
        const slot0 = await client.readContract({
          address: poolAddress,
          abi: poolAbi,
          functionName: "slot0",
        });
        const sqrtPriceX96 = slot0[0];
        if (sqrtPriceX96 <= 0n) continue;

        const addr0 = getAddress(wrapped.address);
        const addr1 = getAddress(stable.address);
        const wrappedIsToken0 = addr0.toLowerCase() < addr1.toLowerCase();
        const dec0 = wrappedIsToken0 ? wrapped.decimals : stable.decimals;
        const dec1 = wrappedIsToken0 ? stable.decimals : wrapped.decimals;

        const usdPerNative = nativeUsdPerUnitFromPoolSpot({
          sqrtPriceX96,
          wrappedIsToken0,
          dec0,
          dec1,
        });
        if (!usdPerNative) continue;

        return {
          usdPerNative,
          nativeSymbol: config.nativeSymbol,
          source: "uniswap_pool",
          poolAddress,
          fee,
        };
      } catch {
        continue;
      }
    }
  }

  return null;
}
