import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsdEstimateBuffer,
  sumGasCostWei,
  txGasCostWei,
  usdCreditBalanceCoversEstimate,
  weiToUsdCreditDebitAmount,
} from "./relayerGasCost.js";

test("txGasCostWei includes l1Fee on OP-stack receipts", () => {
  assert.equal(
    txGasCostWei({ gasUsed: 100_000n, effectiveGasPrice: 1_000_000_000n, l1Fee: 50_000_000_000_000n }),
    100_000n * 1_000_000_000n + 50_000_000_000_000n,
  );
});

test("sumGasCostWei aggregates", () => {
  const total = sumGasCostWei([
    { gasUsed: 50_000n, effectiveGasPrice: 2n ** 9n },
    { gasUsed: 30_000n, effectiveGasPrice: 2n ** 9n },
  ]);
  assert.equal(total, 80_000n * 2n ** 9n);
});

test("weiToUsdCreditDebitAmount converts ETH gas to negative USD", () => {
  const wei = 10n ** 15n; // 0.001 ETH
  const debit = weiToUsdCreditDebitAmount(wei, "2500");
  assert.equal(debit, "-2.5");
});

test("applyUsdEstimateBuffer and balance check", () => {
  const est = applyUsdEstimateBuffer("10", 1500);
  assert.ok(Number(est) > 10);
  assert.equal(usdCreditBalanceCoversEstimate("12", est), true);
  assert.equal(usdCreditBalanceCoversEstimate("10", est), false);
});
