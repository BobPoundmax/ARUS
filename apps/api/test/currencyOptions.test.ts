import test from "node:test";
import assert from "node:assert/strict";
import { CHAIN_REGISTRY } from "@arus/contracts";
import {
  buildNetworkPayloadFromTagged,
  extractRowsFromFullCurrencies,
  guessNetworkFromPayCode,
  parsePayCurrencyAllowlist,
  pickPayCodeFromFullCurrencyRow,
  rowsFromPlainCodes,
} from "../src/billing/currencyOptionsModel.ts";
import { resolveSupportedChainId, tagBillingRowsWithChainId } from "../src/billing/billingChainFilter.ts";

test("pickPayCodeFromFullCurrencyRow prefers unique slug over short ticker", () => {
  assert.equal(
    pickPayCodeFromFullCurrencyRow({ currency: "usdc", code: "usdcbase", name: "USDC", network: "BASE" }),
    "usdcbase",
  );
});

test("extractRowsFromFullCurrencies uses pickPayCodeFromFullCurrencyRow", () => {
  const rows = extractRowsFromFullCurrencies({
    currencies: [{ currency: "usdc", code: "usdcarb", name: "USDC", network: "ARBITRUM" }],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.code, "usdcarb");
});

test("parsePayCurrencyAllowlist parses CSV", () => {
  const s = parsePayCurrencyAllowlist(" usdtbsc , USDTTRC20 ");
  assert.ok(s);
  assert.equal(s!.has("usdtbsc"), true);
  assert.equal(s!.has("usdttrc20"), true);
});

test("guessNetworkFromPayCode heuristics", () => {
  assert.match(guessNetworkFromPayCode("usdttrc20"), /TRON/i);
  assert.match(guessNetworkFromPayCode("usdtbsc"), /BSC/i);
});

test("extractRowsFromFullCurrencies reads wrapped array", () => {
  const rows = extractRowsFromFullCurrencies({
    currencies: [
      { currency: "usdtbsc", name: "USDT", network: "BSC" },
      { currency: "btc", name: "Bitcoin", network: "BTC" },
    ],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.code, "usdtbsc");
});

test("buildNetworkPayloadFromTagged groups by chainId and allowlists", () => {
  const rows = rowsFromPlainCodes(["usdtbsc", "usdttrc20", "btc", "usdtmatic", "usdterc20"]);
  const tagged = tagBillingRowsWithChainId(rows);
  const { networks, validCodes } = buildNetworkPayloadFromTagged(tagged, new Set(["usdtbsc", "btc", "usdtmatic"]));
  assert.equal(validCodes.size, 1);
  assert.equal(validCodes.has("usdtmatic"), true);
  const baseNet = networks.find((n) => n.id === "137");
  assert.ok(baseNet);
  assert.equal(baseNet!.coins.length, 1);
  assert.equal(baseNet!.coins[0]!.code, "usdtmatic");
});

test("buildNetworkPayloadFromTagged uses registry label for Base", () => {
  const tagged = tagBillingRowsWithChainId([
    { code: "usdtbase", name: "USDT", network: "Ethereum / L2" },
  ]);
  const { networks } = buildNetworkPayloadFromTagged(tagged, null);
  const base = networks.find((n) => n.id === "8453");
  assert.ok(base);
  assert.equal(base!.id, "8453");
  const expected = `${CHAIN_REGISTRY["8453"].name} (8453)`;
  assert.equal(base!.label, expected);
});
