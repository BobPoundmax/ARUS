import test from "node:test";
import assert from "node:assert/strict";
import {
  creditBalanceIsZeroOrNegative,
  enforceRebalanceSolvency,
  InsufficientCreditForRebalanceError,
  usdRationalToLedgerAmount,
} from "../src/billing/platformFee.js";
import { getUsdCreditBalance } from "../src/billing/balance.js";
import { accountLedgerEntries } from "../src/db/schema.js";
import type { Db } from "../src/db/client.js";

test("creditBalanceIsZeroOrNegative", () => {
  assert.equal(creditBalanceIsZeroOrNegative("0"), true);
  assert.equal(creditBalanceIsZeroOrNegative("-1"), true);
  assert.equal(creditBalanceIsZeroOrNegative("0.01"), false);
});

test("usdRationalToLedgerAmount formats debits", () => {
  assert.equal(usdRationalToLedgerAmount({ num: 1n, den: 100n }), "0.01");
});

test("enforceRebalanceSolvency rejects zero balance", async () => {
  const ledger = [{ userId: "u1", amount: "0" }];
  const db = {
    select() {
      return {
        from(table: unknown) {
          if (table !== accountLedgerEntries) throw new Error("unexpected table");
          return {
            where() {
              return {
                async then(resolve: (v: unknown) => void) {
                  const total = ledger
                    .filter((r) => r.userId === "u1")
                    .reduce((acc, r) => acc + Number(r.amount), 0);
                  resolve([{ total: String(total) }]);
                },
              };
            },
          };
        },
      };
    },
  } as unknown as Db;

  assert.equal(await getUsdCreditBalance(db, "u1"), "0");
  await assert.rejects(() => enforceRebalanceSolvency(db, "u1"), InsufficientCreditForRebalanceError);
});

test("getUsdCreditBalance allows negative totals", async () => {
  const db = {
    select() {
      return {
        from() {
          return {
            where() {
              return Promise.resolve([{ total: "-2.5" }]);
            },
          };
        },
      };
    },
  } as unknown as Db;
  assert.equal(await getUsdCreditBalance(db, "u1"), "-2.5");
  assert.equal(creditBalanceIsZeroOrNegative("-2.5"), true);
});
