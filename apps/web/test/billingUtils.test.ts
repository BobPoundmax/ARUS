import test from "node:test";
import assert from "node:assert/strict";
import {
  pickDefaultPayCurrency,
  resolveInitialBillingSelection,
  type CurrencyOptionsResponse,
} from "../src/lib/billingUtils.ts";

const sampleNetworks: CurrencyOptionsResponse["networks"] = [
  {
    id: "1",
    chainId: 1,
    label: "Ethereum (1)",
    coins: [
      { code: "usdterc20", label: "USDT (usdterc20)" },
      { code: "usdc", label: "USDC (usdc)" },
    ],
  },
  {
    id: "8453",
    chainId: 8453,
    label: "Base (8453)",
    coins: [
      { code: "usdtbase", label: "USDT (usdtbase)" },
      { code: "usdcbase", label: "USDC (usdcbase)" },
    ],
  },
  {
    id: "137",
    chainId: 137,
    label: "Polygon (137)",
    coins: [{ code: "usdtmatic", label: "USDT (usdtmatic)" }],
  },
];

test("resolveInitialBillingSelection prefers account uiChainId Base", () => {
  const data: CurrencyOptionsResponse = {
    networks: sampleNetworks,
    defaultNetworkId: "1",
    defaultPayCurrency: "usdterc20",
  };
  const sel = resolveInitialBillingSelection(data, 8453);
  assert.equal(sel.networkId, "8453");
  assert.equal(sel.payCurrency, "usdcbase");
});

test("resolveInitialBillingSelection uses defaultPayCurrency on preferred network when listed", () => {
  const data: CurrencyOptionsResponse = {
    networks: sampleNetworks,
    defaultNetworkId: "1",
    defaultPayCurrency: "usdtbase",
  };
  const sel = resolveInitialBillingSelection(data, 8453);
  assert.equal(sel.networkId, "8453");
  assert.equal(sel.payCurrency, "usdtbase");
});

test("resolveInitialBillingSelection falls back when ui chain has no coins", () => {
  const data: CurrencyOptionsResponse = {
    networks: sampleNetworks.filter((n) => n.id !== "8453"),
    defaultNetworkId: "137",
    defaultPayCurrency: "usdtmatic",
  };
  const sel = resolveInitialBillingSelection(data, 8453);
  assert.equal(sel.networkId, "137");
  assert.equal(sel.payCurrency, "usdtmatic");
});

test("resolveInitialBillingSelection falls back for unsupported uiChainId", () => {
  const data: CurrencyOptionsResponse = {
    networks: sampleNetworks,
    defaultNetworkId: "1",
    defaultPayCurrency: "usdterc20",
  };
  const sel = resolveInitialBillingSelection(data, 999);
  assert.equal(sel.networkId, "1");
  assert.equal(sel.payCurrency, "usdterc20");
});

test("resolveInitialBillingSelection prefers network with coins when ui chain is listed but empty", () => {
  const withEmptyBase: CurrencyOptionsResponse = {
    networks: [
      { id: "8453", chainId: 8453, label: "Base (8453)", coins: [] },
      ...sampleNetworks.filter((n) => n.id !== "8453"),
    ],
    defaultNetworkId: "1",
    defaultPayCurrency: "usdterc20",
  };
  const sel = resolveInitialBillingSelection(withEmptyBase, 8453);
  assert.equal(sel.networkId, "1");
  assert.equal(sel.payCurrency, "usdterc20");
});

test("resolveInitialBillingSelection when no network has coins uses first id and empty pay currency", () => {
  const data: CurrencyOptionsResponse = {
    networks: sampleNetworks.map((n) => ({ ...n, coins: [] })),
    defaultNetworkId: "1",
    defaultPayCurrency: "usdterc20",
  };
  const sel = resolveInitialBillingSelection(data, 8453);
  assert.equal(sel.networkId, "1");
  assert.equal(sel.payCurrency, "");
});

test("pickDefaultPayCurrency prefers USDC then USDT", () => {
  const coins = [
    { code: "eth", label: "ETH" },
    { code: "usdtbase", label: "USDT" },
    { code: "usdcbase", label: "USDC" },
  ];
  assert.equal(pickDefaultPayCurrency(coins), "usdcbase");
  assert.equal(
    pickDefaultPayCurrency([{ code: "eth", label: "ETH" }, { code: "usdtbase", label: "USDT" }]),
    "usdtbase",
  );
});
