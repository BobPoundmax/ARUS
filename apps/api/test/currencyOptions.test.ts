import test from "node:test";
import assert from "node:assert/strict";
import {
  buildNetworkPayload,
  extractRowsFromFullCurrencies,
  guessNetworkFromPayCode,
  parsePayCurrencyAllowlist,
  rowsFromPlainCodes,
} from "../src/billing/currencyOptionsModel.ts";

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
