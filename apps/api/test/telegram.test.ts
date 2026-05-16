import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeTelegramUsername,
  parseInitDataUser,
  validateTelegramInitData,
} from "../src/lib/telegram.ts";
import crypto from "node:crypto";

test("validateTelegramInitData returns true for correct hash", () => {
  const botToken = "123456:ABCDEF0123456789ABCDEF0123456789ABCD";
  const authDate = "1710000000";
  const user = JSON.stringify({ id: 1, first_name: "Alice", username: "alice" });

  const entries: Array<[string, string]> = [
    ["auth_date", authDate],
    ["user", user],
  ];
  entries.sort(([a], [b]) => a.localeCompare(b));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join("\n");

  const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");

  const initData = entries.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&") + `&hash=${hash}`;
  assert.equal(validateTelegramInitData(initData, botToken), true);
});

test("normalizeTelegramUsername trims @ and lowercases", () => {
  assert.equal(normalizeTelegramUsername("Alice"), "alice");
  assert.equal(normalizeTelegramUsername("@Bob"), "bob");
  assert.equal(normalizeTelegramUsername("  @Carol  "), "carol");
  assert.equal(normalizeTelegramUsername(""), null);
  assert.equal(normalizeTelegramUsername("   "), null);
  assert.equal(normalizeTelegramUsername(undefined), null);
});

test("parseInitDataUser extracts username", () => {
  const user = JSON.stringify({ id: 42, username: "dave" });
  const initData = `user=${encodeURIComponent(user)}&auth_date=1`;
  assert.deepEqual(parseInitDataUser(initData), { id: 42, username: "dave" });
});

test("validateTelegramInitData returns false for wrong hash", () => {
  const botToken = "123456:ABCDEF0123456789ABCDEF0123456789ABCD";
  const initData = "user=%7B%22id%22%3A1%7D&auth_date=1710000000&hash=deadbeef";
  assert.equal(validateTelegramInitData(initData, botToken), false);
});

