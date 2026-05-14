import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNetworkPayload,
  extractRowsFromFullCurrencies,
  guessNetworkFromPayCode,
  parsePayCurrencyAllowlist,
  rowsFromPlainCodes,
} from "../src/billing/currencyOptionsModel.ts";
import { resolveBillingRowChainId } from "../src/billing/billingChainFilter.ts";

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

test("extractRowsFromFullCurrencies reads optional coin icon URL", () => {
  const rows = extractRowsFromFullCurrencies({
    currencies: [{ currency: "usdtmatic", name: "USDT", network: "Polygon", logo_url: "https://cdn.example/x.png" }],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.coinIconUrl, "https://cdn.example/x.png");
});

test("buildNetworkPayload sets chainIdHint when resolver passed", () => {
  const rows = [
    { code: "usdtmatic", name: "USDT", network: "Polygon" },
    { code: "usdterc20", name: "USDT", network: "ETH" },
  ];
  const { networks } = buildNetworkPayload(rows, null, resolveBillingRowChainId);
  const poly = networks.find((n) => n.label === "Polygon");
  const eth = networks.find((n) => n.label === "ETH");
  assert.equal(poly?.chainIdHint, 137);
  assert.equal(eth?.chainIdHint, 1);
});

test("buildNetworkPayload groups and allowlists", () => {
  const rows = rowsFromPlainCodes(["usdtbsc", "usdttrc20", "btc"]);
  const { networks, validCodes } = buildNetworkPayload(rows, new Set(["usdtbsc", "btc"]));
  assert.equal(validCodes.size, 2);
  assert.ok(networks.length >= 1);
  const allCodes = networks.flatMap((n) => n.coins.map((c) => c.code));
  assert.ok(allCodes.includes("usdtbsc"));
  assert.ok(allCodes.includes("btc"));
  assert.ok(!allCodes.includes("usdttrc20"));
});
