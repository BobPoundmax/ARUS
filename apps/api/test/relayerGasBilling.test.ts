import test from "node:test";
import assert from "node:assert/strict";
import { txGasCostWei } from "@arus/domain";
import {
  assertSufficientCreditForEstimatedGas,
  debitRelayerGasFromReceipts,
  debitRelayerGasUsd,
  InsufficientCreditForGasError,
} from "../src/billing/relayerGasBilling.ts";
import { getNativeUsdRate, NativeUsdRateStaleError } from "../src/billing/nativeUsdRates.ts";
import type { Db } from "../src/db/client.js";

test("assertSufficientCreditForEstimatedGas rejects low balance", () => {
  assert.throws(
    () => assertSufficientCreditForEstimatedGas("1", "5"),
    InsufficientCreditForGasError,
  );
});

test("debitRelayerGasUsd is idempotent per tx hash", async () => {
  const ledger: { idempotencyKey: string; amount: string }[] = [];
  const db = {
    insert() {
      return {
        values(v: { idempotencyKey: string; amount: string }) {
          if (!ledger.some((r) => r.idempotencyKey === v.idempotencyKey)) {
            ledger.push({ idempotencyKey: v.idempotencyKey, amount: v.amount });
          }
          return { onConflictDoNothing: async () => {} };
        },
      };
    },
  } as unknown as Db;

  const rate = {
    chainId: 8453,
    nativeSymbol: "ETH",
    usdPerNative: "2500",
    source: "uniswap_pool",
    updatedAt: new Date(),
  };
  const wei = txGasCostWei({ gasUsed: 100_000n, effectiveGasPrice: 1_000_000_000n });
  const ok1 = await debitRelayerGasUsd(db, {
    userId: "u1",
    chainId: 8453,
    jobId: "j1",
    positionId: "p1",
    txHash: "0xabc",
    gasWei: wei,
    rate,
  });
  const ok2 = await debitRelayerGasUsd(db, {
    userId: "u1",
    chainId: 8453,
    jobId: "j1",
    positionId: "p1",
    txHash: "0xabc",
    gasWei: wei,
    rate,
  });
  assert.equal(ok1, true);
  assert.equal(ok2, true);
  assert.equal(ledger.length, 1);
  assert.ok(ledger[0]!.amount.startsWith("-"));
});

test("debitRelayerGasFromReceipts sums receipt gas into ledger debits", async () => {
  const ledger: { idempotencyKey: string; amount: string }[] = [];
  const db = {
    insert() {
      return {
        values(v: { idempotencyKey: string; amount: string }) {
          if (!ledger.some((r) => r.idempotencyKey === v.idempotencyKey)) {
            ledger.push({ idempotencyKey: v.idempotencyKey, amount: v.amount });
          }
          return { onConflictDoNothing: async () => {} };
        },
      };
    },
  } as unknown as Db;

  const rate = {
    chainId: 8453,
    nativeSymbol: "ETH",
    usdPerNative: "2500",
    source: "uniswap_pool",
    updatedAt: new Date(),
  };

  await debitRelayerGasFromReceipts(db, {
    userId: "u1",
    chainId: 8453,
    jobId: "j1",
    positionId: "p1",
    receipts: [
      {
        hash: "0x111",
        receipt: { gasUsed: 50_000n, effectiveGasPrice: 1_000_000_000n },
      },
      {
        hash: "0x222",
        receipt: { gasUsed: 120_000n, effectiveGasPrice: 2_000_000_000n, l1Fee: 100n },
      },
    ],
    rate,
  });

  assert.equal(ledger.length, 2);
  assert.ok(ledger.every((row) => row.amount.startsWith("-")));
  const totalWei =
    txGasCostWei({ gasUsed: 50_000n, effectiveGasPrice: 1_000_000_000n }) +
    txGasCostWei({ gasUsed: 120_000n, effectiveGasPrice: 2_000_000_000n, l1Fee: 100n });
  const expectedSingle = await debitRelayerGasUsd(db, {
    userId: "u1",
    chainId: 8453,
    jobId: "j1",
    positionId: "p1",
    txHash: "0x333",
    gasWei: totalWei,
    rate,
  });
  assert.equal(expectedSingle, true);
  assert.equal(ledger.length, 3);
});

test("getNativeUsdRate throws stale when updated_at too old", async () => {
  const staleAt = new Date(Date.now() - 10_000_000);
  const db = {
    select() {
      return {
        from() {
          return {
            where() {
              return {
                limit: async () => [
                  {
                    chainId: 8453,
                    nativeSymbol: "ETH",
                    usdPerNative: "2500",
                    source: "uniswap_pool",
                    updatedAt: staleAt,
                  },
                ],
              };
            },
          };
        },
      };
    },
  } as unknown as Db;

  await assert.rejects(() => getNativeUsdRate(db, 8453), NativeUsdRateStaleError);
});
