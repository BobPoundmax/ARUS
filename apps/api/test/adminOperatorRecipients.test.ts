import test from "node:test";
import assert from "node:assert/strict";
import { listAdminOperatorTelegramIds } from "../src/admin/adminOperatorRecipients.js";
import type { Env } from "../src/lib/env.js";

function mockEnv(overrides: {
  ids?: string;
  usernames?: string;
}): Env {
  return {
    ADMIN_ALLOWED_TELEGRAM_IDS: overrides.ids ?? "",
    ADMIN_ALLOWED_TELEGRAM_USERNAMES: overrides.usernames ?? "",
  } as Env;
}

test("listAdminOperatorTelegramIds deduplicates id and username for same operator", async () => {
  const ids = await listAdminOperatorTelegramIds(
    mockEnv({ ids: "378939739", usernames: "ivanvinnikov" }),
  );
  assert.deepEqual(ids, [378939739]);
});

test("listAdminOperatorTelegramIds returns multiple distinct operators", async () => {
  const ids = await listAdminOperatorTelegramIds(
    mockEnv({ ids: "111,222", usernames: "alice" }),
  );
  assert.deepEqual(ids.sort((a, b) => a - b), [111, 222]);
});

test("listAdminOperatorTelegramIds empty when allowlists unset", async () => {
  const ids = await listAdminOperatorTelegramIds(mockEnv({}));
  assert.deepEqual(ids, []);
});
