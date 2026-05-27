import test from "node:test";
import assert from "node:assert/strict";
import { comparePositionVolume } from "@arus/domain";
import { simplifyRational as sr } from "@arus/domain";

test("comparePositionVolume keeps higher USD position first", () => {
  const high = sr({ num: 500n, den: 1n });
  const low = sr({ num: 100n, den: 1n });
  assert.ok(comparePositionVolume(high, low, "1", "2") < 0);
  assert.ok(comparePositionVolume(low, high, "1", "2") > 0);
});

test("comparePositionVolume tie-breaks on nftTokenId desc", () => {
  const usd = sr({ num: 100n, den: 1n });
  assert.ok(comparePositionVolume(usd, usd, "99", "10") < 0);
  assert.ok(comparePositionVolume(usd, usd, "10", "99") > 0);
});
