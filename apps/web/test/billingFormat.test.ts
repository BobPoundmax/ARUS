import test from "node:test";
import assert from "node:assert/strict";
import {
  formatUsdCreditBalanceFixed8dp,
  formatUsdCreditHeader2dp,
} from "../src/lib/billingFormat.ts";

test("formatUsdCreditBalanceFixed8dp preserves signup promo amount", () => {
  assert.equal(formatUsdCreditBalanceFixed8dp("0.99999999"), "0.99999999");
});

test("formatUsdCreditBalanceFixed8dp pads whole numbers", () => {
  assert.equal(formatUsdCreditBalanceFixed8dp("1"), "1.00000000");
});

test("formatUsdCreditBalanceFixed8dp handles zero and null", () => {
  assert.equal(formatUsdCreditBalanceFixed8dp("0"), "0.00000000");
  assert.equal(formatUsdCreditBalanceFixed8dp(null), "0.00000000");
});

test("formatUsdCreditBalanceFixed8dp pads shorter fractions", () => {
  assert.equal(formatUsdCreditBalanceFixed8dp("1.5"), "1.50000000");
});

test("formatUsdCreditBalanceFixed8dp truncates excess fractional digits", () => {
  assert.equal(formatUsdCreditBalanceFixed8dp("1.123456789"), "1.12345678");
});

test("formatUsdCreditHeader2dp formats subscription prices", () => {
  assert.equal(formatUsdCreditHeader2dp("1"), "1.00");
  assert.equal(formatUsdCreditHeader2dp("10"), "10.00");
});
