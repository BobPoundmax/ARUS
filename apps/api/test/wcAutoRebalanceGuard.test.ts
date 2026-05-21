import test from "node:test";
import assert from "node:assert/strict";
import { assertWcAutoRebalanceAllowed } from "../src/lib/wcAutoRebalanceGuard.ts";
import { WC_AUTO_REBALANCE_UNAVAILABLE } from "../src/lib/wcAutoRebalancePolicy.ts";
import { wallets } from "../src/db/schema.js";
import type { Db } from "../src/db/client.js";
import type { Env } from "../src/lib/env.js";

function mockDbWalletMode(mode: "wc" | "pk" | null): Db {
  return {
    select() {
      return {
        from(table: unknown) {
          if (table !== wallets) throw new Error("unexpected table");
          return {
            where() {
              return {
                orderBy() {
                  return {
                    limit: async () =>
                      mode === null ? [] : [{ mode }],
                  };
                },
              };
            },
          };
        },
      };
    },
  } as unknown as Db;
}

test("assertWcAutoRebalanceAllowed blocks WC when chain not in allowlist", async () => {
  const env = { WC_AUTO_REBALANCE_CHAIN_IDS: "" } as Env;
  const result = await assertWcAutoRebalanceAllowed(mockDbWalletMode("wc"), env, "u1", 8453);
  assert.deepEqual(result, { ok: false, error: WC_AUTO_REBALANCE_UNAVAILABLE });
});

test("assertWcAutoRebalanceAllowed allows WC when chain is allowlisted", async () => {
  const env = { WC_AUTO_REBALANCE_CHAIN_IDS: "8453" } as Env;
  const result = await assertWcAutoRebalanceAllowed(mockDbWalletMode("wc"), env, "u1", 8453);
  assert.deepEqual(result, { ok: true });
});

test("assertWcAutoRebalanceAllowed skips check for PK wallet", async () => {
  const env = { WC_AUTO_REBALANCE_CHAIN_IDS: "" } as Env;
  const result = await assertWcAutoRebalanceAllowed(mockDbWalletMode("pk"), env, "u1", 8453);
  assert.deepEqual(result, { ok: true });
});
