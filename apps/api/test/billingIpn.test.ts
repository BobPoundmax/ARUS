import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  canonicalJsonForNowpaymentsIpn,
  sortKeysDeep,
  verifyNowpaymentsIpnSignature,
} from "../src/billing/nowpaymentsIpn.ts";

test("sortKeysDeep sorts object keys recursively", () => {
  const input = { z: 1, a: { m: 2, b: 3 } };
  const sorted = sortKeysDeep(input) as Record<string, unknown>;
  assert.deepEqual(Object.keys(sorted), ["a", "z"]);
  const inner = sorted.a as Record<string, unknown>;
  assert.deepEqual(Object.keys(inner), ["b", "m"]);
});

test("verifyNowpaymentsIpnSignature accepts valid HMAC-SHA512", () => {
  const secret = "test-ipn-secret";
  const body = { payment_id: 42, payment_status: "finished", order_id: "x" };
  const canonical = canonicalJsonForNowpaymentsIpn(body);
  const sig = createHmac("sha512", secret).update(canonical, "utf8").digest("hex");
  assert.equal(verifyNowpaymentsIpnSignature(body, sig, secret), true);
});

test("verifyNowpaymentsIpnSignature rejects wrong secret", () => {
  const body = { a: 1 };
  const canonical = canonicalJsonForNowpaymentsIpn(body);
  const sig = createHmac("sha512", "good").update(canonical, "utf8").digest("hex");
  assert.equal(verifyNowpaymentsIpnSignature(body, sig, "bad"), false);
});
