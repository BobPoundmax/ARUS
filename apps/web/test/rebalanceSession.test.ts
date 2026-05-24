import test from "node:test";
import assert from "node:assert/strict";
import {
  isAnyRebalanceInFlight,
  setRebalanceInFlight,
  clearRebalanceInFlight,
  getRebalanceLastMintHash,
} from "../src/lib/rebalanceSession.js";

const store = new Map<string, string>();
(globalThis as { sessionStorage?: Storage }).sessionStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    store.set(k, v);
  },
  removeItem: (k: string) => {
    store.delete(k);
  },
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
  clear: () => store.clear(),
};

test("rebalanceSession tracks in-flight and mint hash", () => {
  store.clear();
  assert.equal(isAnyRebalanceInFlight(), false);
  setRebalanceInFlight("pos-1", "0x" + "a".repeat(64));
  assert.equal(isAnyRebalanceInFlight(), true);
  assert.equal(getRebalanceLastMintHash("pos-1"), "0x" + "a".repeat(64));
  clearRebalanceInFlight("pos-1");
  assert.equal(isAnyRebalanceInFlight(), false);
});
