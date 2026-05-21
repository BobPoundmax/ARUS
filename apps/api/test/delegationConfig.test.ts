import test from "node:test";
import assert from "node:assert/strict";
import {
  getRebalanceDelegateAddressFromEnv,
  listConfiguredDelegateChainIds,
  parseDelegateAddressesFromProcessEnv,
} from "../src/lib/delegationConfig.ts";
import type { Env } from "../src/lib/env.js";

test("parseDelegateAddressesFromProcessEnv reads REBALANCE_DELEGATE_ADDRESS_<chainId>", () => {
  const prev = process.env.REBALANCE_DELEGATE_ADDRESS_42161;
  process.env.REBALANCE_DELEGATE_ADDRESS_42161 = "0x00000000000000000000000000000000000000ab";
  try {
    const map = parseDelegateAddressesFromProcessEnv();
    assert.equal(map[42161], "0x00000000000000000000000000000000000000ab");
  } finally {
    if (prev === undefined) delete process.env.REBALANCE_DELEGATE_ADDRESS_42161;
    else process.env.REBALANCE_DELEGATE_ADDRESS_42161 = prev;
  }
});

test("getRebalanceDelegateAddressFromEnv ignores zero address", () => {
  const prev = process.env.REBALANCE_DELEGATE_ADDRESS_8453;
  process.env.REBALANCE_DELEGATE_ADDRESS_8453 = "0x0000000000000000000000000000000000000000";
  const env = { REBALANCE_DELEGATE_ADDRESS_8453: undefined } as Env;
  try {
    assert.equal(getRebalanceDelegateAddressFromEnv(env, 8453), null);
  } finally {
    if (prev === undefined) delete process.env.REBALANCE_DELEGATE_ADDRESS_8453;
    else process.env.REBALANCE_DELEGATE_ADDRESS_8453 = prev;
  }
});

test("listConfiguredDelegateChainIds returns chains with non-zero delegate", () => {
  const prev8453 = process.env.REBALANCE_DELEGATE_ADDRESS_8453;
  process.env.REBALANCE_DELEGATE_ADDRESS_8453 = "0x00000000000000000000000000000000000000c1";
  const env = {} as Env;
  try {
    const ids = listConfiguredDelegateChainIds(env);
    assert.ok(ids.includes(8453));
  } finally {
    if (prev8453 === undefined) delete process.env.REBALANCE_DELEGATE_ADDRESS_8453;
    else process.env.REBALANCE_DELEGATE_ADDRESS_8453 = prev8453;
  }
});
