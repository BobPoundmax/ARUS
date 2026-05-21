import test from "node:test";
import assert from "node:assert/strict";
import { readUniswapUsdPerNative } from "../src/billing/uniswapNativeUsdRate.ts";
import { getNativeUsdQuoteConfig } from "../src/billing/nativeUsdQuoteConfig.ts";

test("readUniswapUsdPerNative: stable native xDAI returns 1 USD", async () => {
  const result = await readUniswapUsdPerNative({} as never, {} as never, 100);
  assert.ok(result);
  assert.equal(result.usdPerNative, "1");
  assert.equal(result.source, "stable_native");
  assert.equal(result.nativeSymbol, "xDAI");
});

test("getNativeUsdQuoteConfig: Base uses WETH/USDC pool quote", () => {
  const cfg = getNativeUsdQuoteConfig(8453);
  assert.ok(cfg && !("usdPerNative" in cfg));
  if ("wrappedSymbol" in cfg) {
    assert.equal(cfg.wrappedSymbol, "WETH");
    assert.deepEqual(cfg.stableSymbols, ["USDC", "USDT"]);
    assert.equal(cfg.nativeSymbol, "ETH");
  }
});

test("getNativeUsdQuoteConfig: BSC has no pool quote (fallback env only)", () => {
  assert.equal(getNativeUsdQuoteConfig(56), undefined);
});
