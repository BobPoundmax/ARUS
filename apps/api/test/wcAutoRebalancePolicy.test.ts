import test from "node:test";
import assert from "node:assert/strict";
import {
  getWcAutoRebalanceChainIds,
  isWcAutoRebalanceEnabledForChain,
  parseWcAutoRebalanceChainIds,
  WC_AUTO_REBALANCE_UNAVAILABLE,
} from "../src/lib/wcAutoRebalancePolicy.ts";
import type { Env } from "../src/lib/env.js";

test("parseWcAutoRebalanceChainIds empty and deduped", () => {
  assert.deepEqual(parseWcAutoRebalanceChainIds(""), []);
  assert.deepEqual(parseWcAutoRebalanceChainIds(undefined), []);
  assert.deepEqual(parseWcAutoRebalanceChainIds("8453, 42161,8453"), [8453, 42161]);
});

test("isWcAutoRebalanceEnabledForChain respects env allowlist", () => {
  const env = { WC_AUTO_REBALANCE_CHAIN_IDS: "8453" } as Env;
  assert.equal(isWcAutoRebalanceEnabledForChain(8453, env), true);
  assert.equal(isWcAutoRebalanceEnabledForChain(1, env), false);
});

test("getWcAutoRebalanceChainIds default empty blocks all WC chains", () => {
  const env = { WC_AUTO_REBALANCE_CHAIN_IDS: "" } as Env;
  assert.deepEqual(getWcAutoRebalanceChainIds(env), []);
});

test("WC_AUTO_REBALANCE_UNAVAILABLE error code", () => {
  assert.equal(WC_AUTO_REBALANCE_UNAVAILABLE, "wc_auto_rebalance_unavailable");
});
