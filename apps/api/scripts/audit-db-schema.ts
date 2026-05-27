/**
 * Audit live DB columns vs Drizzle schema expectations.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import postgres from "postgres";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../../../.env") });

const EXPECTED: Record<string, string[]> = {
  profiles: [
    "user_id",
    "ui_default_chain_id",
    "locale",
    "utilization_percent",
    "telegram_chat_id",
    "billing_credit_paused",
    "subscription_tier",
    "subscription_expires_at",
    "subscription_auto_renew",
    "subscription_last_paid_usd",
    "subscription_renewal_tier",
  ],
  account_ledger_entries: [
    "id",
    "user_id",
    "amount",
    "currency",
    "type",
    "reference",
    "idempotency_key",
    "created_at",
  ],
  deposit_intents: [
    "id",
    "user_id",
    "nowpayments_payment_id",
    "order_id",
    "expected_usd_credit",
    "price_currency",
    "pay_currency",
    "status",
    "last_np_payment_status",
    "pay_address",
    "pay_amount",
    "invoice_url",
    "np_create_response",
    "created_at",
    "updated_at",
  ],
};

async function main(): Promise<void> {
  const raw = process.env.DATABASE_URL?.trim();
  if (!raw) throw new Error("DATABASE_URL is not set");
  let url = raw;
  if (!url.includes("sslmode=") && url.includes("render.com")) {
    url += url.includes("?") ? "&sslmode=require" : "?sslmode=require";
  }

  const sql = postgres(url, { max: 1, connect_timeout: 15 });
  try {
    let anyMissing = false;
    for (const [table, expectedCols] of Object.entries(EXPECTED)) {
      const rows = await sql`
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ${table}
        ORDER BY column_name
      `;
      const actual = new Set(rows.map((r) => r.column_name as string));
      const missing = expectedCols.filter((c) => !actual.has(c));
      const extra = [...actual].filter((c) => !expectedCols.includes(c)).sort();
      console.log(`\n=== ${table} ===`);
      console.log("missing:", missing.length ? missing.join(", ") : "(none)");
      console.log("extra:", extra.length ? extra.join(", ") : "(none)");
      if (missing.length) anyMissing = true;
    }

    // Smoke-test subscription query used by API
    try {
      const sample = await sql`
        SELECT
          subscription_tier,
          subscription_expires_at,
          subscription_auto_renew,
          subscription_last_paid_usd,
          subscription_renewal_tier
        FROM profiles
        LIMIT 1
      `;
      console.log("\n=== subscription query smoke test ===");
      console.log("ok rows:", sample.length);
    } catch (e) {
      anyMissing = true;
      console.log("\n=== subscription query smoke test ===");
      console.log("FAILED:", e instanceof Error ? e.message : String(e));
    }

    process.exit(anyMissing ? 1 : 0);
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
