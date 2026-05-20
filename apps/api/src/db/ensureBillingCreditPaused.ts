import postgres from "postgres";

/** Idempotent: add profiles.billing_credit_paused if missing. */
export async function ensureBillingCreditPausedColumn(databaseUrl: string): Promise<void> {
  let url = databaseUrl.trim();
  if (!url.includes("sslmode=") && url.includes("render.com")) {
    url += url.includes("?") ? "&sslmode=require" : "?sslmode=require";
  }
  const sql = postgres(url, { max: 1 });
  try {
    await sql.unsafe(
      `ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "billing_credit_paused" boolean NOT NULL DEFAULT false`,
    );
  } finally {
    await sql.end();
  }
}
