import test from "node:test";
import assert from "node:assert/strict";
import { userHasActivePkWallet } from "../src/lib/autoRebalancePolicy.ts";
import { wallets } from "../src/db/schema.js";
import type { Db } from "../src/db/client.js";

test("userHasActivePkWallet is true when latest wallet is PK with encPayload", async () => {
  const db = {
    select() {
      return {
        from(table: unknown) {
          if (table !== wallets) throw new Error("unexpected table");
          return {
            where() {
              return {
                orderBy() {
                  return {
                    limit: async () => [
                      {
                        id: "w1",
                        userId: "u1",
                        mode: "pk",
                        executorAddress: "0xabc",
                        encPayload: "{}",
                        wcSessionRef: null,
                        createdAt: new Date(),
                        revokedAt: null,
                      },
                    ],
                  };
                },
              };
            },
          };
        },
      };
    },
  } as unknown as Db;
  assert.equal(await userHasActivePkWallet(db, "u1"), true);
});

test("userHasActivePkWallet is false for WC-only wallet", async () => {
  const db = {
    select() {
      return {
        from() {
          return {
            where() {
              return {
                orderBy() {
                  return {
                    limit: async () => [
                      {
                        id: "w1",
                        userId: "u1",
                        mode: "wc",
                        executorAddress: "0xabc",
                        encPayload: null,
                        wcSessionRef: "x",
                        createdAt: new Date(),
                        revokedAt: null,
                      },
                    ],
                  };
                },
              };
            },
          };
        },
      };
    },
  } as unknown as Db;
  assert.equal(await userHasActivePkWallet(db, "u1"), false);
});

test("userHasActivePkWallet is false when no wallet", async () => {
  const db = {
    select() {
      return {
        from() {
          return {
            where() {
              return {
                orderBy() {
                  return {
                    limit: async () => [],
                  };
                },
              };
            },
          };
        },
      };
    },
  } as unknown as Db;
  assert.equal(await userHasActivePkWallet(db, "u1"), false);
});
