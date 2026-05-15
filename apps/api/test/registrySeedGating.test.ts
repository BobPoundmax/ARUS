import test from "node:test";
import assert from "node:assert/strict";
import { isZeroPoolAddress } from "../src/db/seed/registryHelpers.js";

test("isZeroPoolAddress detects zero address", () => {
  assert.equal(isZeroPoolAddress("0x0000000000000000000000000000000000000000"), true);
  assert.equal(isZeroPoolAddress("0x1F98431c8aD98523631AE4a59f267346ea31F984"), false);
});
