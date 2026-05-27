import test from "node:test";
import assert from "node:assert/strict";
import {
  networkNameForChainId,
  networkNamesForChainIds,
} from "../src/lib/wcAutoRebalanceNetworks.ts";

const networks = [
  { chainId: 8453, name: "Base", nativeSymbol: "ETH", sortOrder: 1 },
  { chainId: 42161, name: "Arbitrum One", nativeSymbol: "ETH", sortOrder: 2 },
];

test("networkNamesForChainIds maps registry names", () => {
  assert.equal(networkNamesForChainIds([8453, 42161], networks), "Base, Arbitrum One");
  assert.equal(networkNamesForChainIds([], networks), "");
  assert.equal(networkNamesForChainIds([999], networks), "999");
});

test("networkNameForChainId resolves single chain", () => {
  assert.equal(networkNameForChainId(8453, networks), "Base");
  assert.equal(networkNameForChainId(1, networks), "1");
});
