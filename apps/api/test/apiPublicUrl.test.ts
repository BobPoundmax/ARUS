import test from "node:test";
import assert from "node:assert/strict";
import { normalizeApiPublicUrl } from "../src/lib/env.ts";

test("normalizeApiPublicUrl keeps host-only base URL unchanged", () => {
  assert.equal(normalizeApiPublicUrl("https://arus-api.example.com"), "https://arus-api.example.com");
});

test("normalizeApiPublicUrl strips single trailing slash", () => {
  assert.equal(normalizeApiPublicUrl("https://arus-api.example.com/"), "https://arus-api.example.com");
});

test("normalizeApiPublicUrl strips mistaken IPN path suffix", () => {
  assert.equal(
    normalizeApiPublicUrl("https://arus-api.example.com/billing/nowpayments/ipn"),
    "https://arus-api.example.com",
  );
  assert.equal(
    normalizeApiPublicUrl("https://arus-api.example.com/billing/nowpayments/ipn/"),
    "https://arus-api.example.com",
  );
});

test("normalizeApiPublicUrl strips repeated mistaken IPN path suffix", () => {
  assert.equal(
    normalizeApiPublicUrl(
      "https://arus-api.example.com/billing/nowpayments/ipn/billing/nowpayments/ipn",
    ),
    "https://arus-api.example.com",
  );
});
