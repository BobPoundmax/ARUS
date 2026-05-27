import postgres from "postgres";

/** Idempotent: add subscription columns on profiles if missing. */
export async function ensureSubscriptionColumns(databaseUrl: string): Promise<void> {
  let url = databaseUrl.trim();
  if (!url.includes("sslmode=") && url.includes("render.com")) {
    url += url.includes("?") ? "&sslmode=require" : "?sslmode=require";
  }
  const sql = postgres(url, { max: 1 });
  try {
    await sql.unsafe(
      `ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "subscription_tier" text NOT NULL DEFAULT 'free'`,
    );
    await sql.unsafe(
      `ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "subscription_expires_at" timestamptz`,
    );
    await sql.unsafe(
      `ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "subscription_auto_renew" boolean NOT NULL DEFAULT false`,
    );
    await sql.unsafe(
      `ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "subscription_last_paid_usd" numeric(18, 8)`,
    );
    await sql.unsafe(
      `ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "subscription_renewal_tier" text`,
    );
  } finally {
    await sql.end();
  }
}
