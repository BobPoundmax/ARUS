import test from "node:test";
import assert from "node:assert/strict";
import {
  adminOpenAppButtonLabel,
  adminWelcomeMessage,
} from "../src/lib/adminTelegramBotCopy.js";
import { resolveAdminTmaPublicUrl } from "../src/lib/adminTelegramBot.js";
import type { Env } from "../src/lib/env.js";

function mockEnv(overrides: Partial<Env> & { corsOrigin?: string } = {}): Env {
  return {
    CORS_ORIGIN: overrides.corsOrigin ?? "",
    TELEGRAM_BOT_TOKEN: "main-token",
    ADMIN_TELEGRAM_BOT_TOKEN: undefined,
    ...overrides,
  } as Env;
}

test("adminWelcomeMessage includes admin panel hint (ru)", () => {
  const text = adminWelcomeMessage("ru");
  assert.match(text, /ARUS Admin/);
  assert.match(text, /админ-панель/i);
  assert.match(text, /кнопку ниже/i);
});

test("adminWelcomeMessage includes admin panel hint (en)", () => {
  const text = adminWelcomeMessage("en");
  assert.match(text, /Welcome to ARUS Admin/);
  assert.match(text, /admin panel/i);
  assert.match(text, /button below/i);
});

test("adminOpenAppButtonLabel localized", () => {
  assert.equal(adminOpenAppButtonLabel("ru"), "Открыть админ-панель");
  assert.equal(adminOpenAppButtonLabel("en"), "Open admin panel");
});

test("resolveAdminTmaPublicUrl prefers ADMIN_TMA_PUBLIC_URL", () => {
  const prev = process.env.ADMIN_TMA_PUBLIC_URL;
  process.env.ADMIN_TMA_PUBLIC_URL = "https://admin.example.com/";
  try {
    assert.equal(resolveAdminTmaPublicUrl(mockEnv()), "https://admin.example.com");
  } finally {
    if (prev === undefined) delete process.env.ADMIN_TMA_PUBLIC_URL;
    else process.env.ADMIN_TMA_PUBLIC_URL = prev;
  }
});

test("resolveAdminTmaPublicUrl picks admin origin from CORS_ORIGIN", () => {
  const prev = process.env.ADMIN_TMA_PUBLIC_URL;
  delete process.env.ADMIN_TMA_PUBLIC_URL;
  try {
    const url = resolveAdminTmaPublicUrl(
      mockEnv({ corsOrigin: "https://arus-1rpu.onrender.com,https://telegram-mini-admin.onrender.com" }),
    );
    assert.equal(url, "https://telegram-mini-admin.onrender.com");
  } finally {
    if (prev !== undefined) process.env.ADMIN_TMA_PUBLIC_URL = prev;
  }
});

test("resolveAdminTmaPublicUrl falls back to prod admin origin", () => {
  const prev = process.env.ADMIN_TMA_PUBLIC_URL;
  delete process.env.ADMIN_TMA_PUBLIC_URL;
  try {
    const url = resolveAdminTmaPublicUrl(mockEnv());
    assert.equal(url, "https://telegram-mini-admin.onrender.com");
  } finally {
    if (prev !== undefined) process.env.ADMIN_TMA_PUBLIC_URL = prev;
  }
});
