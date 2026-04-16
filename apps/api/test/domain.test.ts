import test from "node:test";
import assert from "node:assert/strict";
import { sortTokens } from "../../../packages/domain/src/index.ts";

test("sortTokens orders by lexicographic lowercase address", () => {
  const a = "0x00000000000000000000000000000000000000aa";
  const b = "0x0000000000000000000000000000000000000011";
  const [t0, t1] = sortTokens(a, b);
  assert.equal(t0.toLowerCase(), b);
  assert.equal(t1.toLowerCase(), a);
});

