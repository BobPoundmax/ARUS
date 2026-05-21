import test from "node:test";
import assert from "node:assert/strict";
import {
  positionHasActiveDelegation,
  userCanAutoRebalance,
} from "../src/lib/autoRebalancePolicy.ts";
import { positionDelegations, wallets } from "../src/db/schema.js";
import type { Db } from "../src/db/client.js";
import type { Env } from "../src/lib/env.js";

const envWithWc8453 = { WC_AUTO_REBALANCE_CHAIN_IDS: "8453" } as Env;
const envWcBlocked = { WC_AUTO_REBALANCE_CHAIN_IDS: "" } as Env;

test("userCanAutoRebalance true when active delegation exists for position", async () => {
  const db = {
    select() {
      return {
        from(table: unknown) {
          if (table === positionDelegations) {
            return {
              where() {
                return { limit: async () => [{ id: "d1" }] };
              },
            };
          }
          if (table === wallets) {
            return {
              where() {
                return {
                  orderBy() {
                    return { limit: async () => [] };
                  },
                };
              },
            };
          }
          throw new Error("unexpected table");
        },
      };
    },
  } as unknown as Db;
  assert.equal(await userCanAutoRebalance(db, envWithWc8453, "u1", "pos1", 8453), true);
});

test("userCanAutoRebalance false for WC delegation when chain not allowlisted", async () => {
  const db = {
    select() {
      return {
        from(table: unknown) {
          if (table === wallets) {
            return {
              where() {
                return {
                  orderBy() {
                    return { limit: async () => [{ mode: "wc", encPayload: null }] };
                  },
                };
              },
            };
          }
          if (table === positionDelegations) {
            return {
              where() {
                return { limit: async () => [{ id: "d1" }] };
              },
            };
          }
          throw new Error("unexpected table");
        },
      };
    },
  } as unknown as Db;
  assert.equal(await userCanAutoRebalance(db, envWcBlocked, "u1", "pos1", 8453), false);
});

test("positionHasActiveDelegation false when no row", async () => {
  const db = {
    select() {
      return {
        from() {
          return {
            where() {
              return { limit: async () => [] };
            },
          };
        },
      };
    },
  } as unknown as Db;
  assert.equal(await positionHasActiveDelegation(db, "pos1"), false);
});
