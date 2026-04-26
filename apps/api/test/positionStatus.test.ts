import test from "node:test";
import assert from "node:assert/strict";
import {
  collectMissingOwnedActivePositionIds,
  isBurnedPositionReadError,
} from "../src/services/uniswap/positionStatus.ts";

test("isBurnedPositionReadError matches common burned/nonexistent token variants", () => {
  const variants = [
    new Error("execution reverted: Invalid token ID"),
    new Error("ERC721: invalid token ID"),
    new Error("owner query for nonexistent token"),
    new Error("execution reverted: nonexistent token"),
  ];
  for (const err of variants) {
    assert.equal(isBurnedPositionReadError(err), true);
  }
  assert.equal(isBurnedPositionReadError(new Error("rpc timeout")), false);
});

test("collectMissingOwnedActivePositionIds closes missing active rows only", () => {
  const existingRows = [
    { id: "p1", nftTokenId: "100", status: "active" },
    { id: "p2", nftTokenId: "101", status: "closed" },
    { id: "p3", nftTokenId: "102", status: "ACTIVE" },
  ];
  const owned = new Set(["100"]);

  const idsToClose = collectMissingOwnedActivePositionIds(existingRows, owned);

  assert.deepEqual(idsToClose, ["p3"]);
});
