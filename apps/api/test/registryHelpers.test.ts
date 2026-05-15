import test from "node:test";
import assert from "node:assert/strict";
import { pairUiLabel, sortTokenAddresses } from "../src/db/seed/registryHelpers.js";

test("sortTokenAddresses orders by lowercase hex", () => {
  const a = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" as const;
  const b = "0xBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" as const;
  assert.deepEqual(sortTokenAddresses(a, b), [a, b]);
  assert.deepEqual(sortTokenAddresses(b, a), [a, b]);
});

test("pairUiLabel formats symbols", () => {
  assert.equal(pairUiLabel("WETH", "USDC"), "WETH/USDC");
});
