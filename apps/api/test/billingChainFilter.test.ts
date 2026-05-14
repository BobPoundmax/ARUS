import test from "node:test";
import assert from "node:assert/strict";
import { extractRowsFromFullCurrencies } from "../src/billing/currencyOptionsModel.ts";
import {
  filterBillingRowsForSupportedChains,
  isBillingRowOnSupportedChain,
} from "../src/billing/billingChainFilter.ts";

test("isBillingRowOnSupportedChain accepts Ethereum / Polygon / Arbitrum / OP / Base rows", () => {
  assert.equal(isBillingRowOnSupportedChain({ code: "usdterc20", name: "USDT", network: "ETH" }), true);
  assert.equal(isBillingRowOnSupportedChain({ code: "usdtmatic", name: "USDT", network: "Polygon" }), true);
  assert.equal(isBillingRowOnSupportedChain({ code: "usdtarb", name: "USDT", network: "ARBITRUM" }), true);
  assert.equal(isBillingRowOnSupportedChain({ code: "usdcop", name: "USDC", network: "OPTIMISM" }), true);
  assert.equal(isBillingRowOnSupportedChain({ code: "usdtbase", name: "USDT", network: "BASE" }), true);
});

test("isBillingRowOnSupportedChain rejects BSC / TRON / BTC", () => {
  assert.equal(isBillingRowOnSupportedChain({ code: "usdtbsc", name: "USDT", network: "BSC" }), false);
  assert.equal(isBillingRowOnSupportedChain({ code: "usdttrc20", name: "USDT", network: "TRON" }), false);
  assert.equal(isBillingRowOnSupportedChain({ code: "btc", name: "BTC", network: "BTC" }), false);
});

test("filterBillingRowsForSupportedChains keeps only supported-chain rows from full-currencies shape", () => {
  const rows = extractRowsFromFullCurrencies({
    currencies: [
      { currency: "usdtbsc", name: "USDT", network: "BSC" },
      { currency: "usdttrc20", name: "USDT", network: "TRON" },
      { currency: "usdterc20", name: "USDT", network: "ETH" },
      { currency: "usdtmatic", name: "USDT", network: "Polygon" },
    ],
  });
  const filtered = filterBillingRowsForSupportedChains(rows);
  const codes = filtered.map((r) => r.code).sort();
  assert.deepEqual(codes, ["usdterc20", "usdtmatic"]);
});

test("pay codes with polygon substring are not rejected as TON", () => {
  assert.equal(isBillingRowOnSupportedChain({ code: "usdtpolygon", name: "USDT", network: "Polygon" }), true);
});
