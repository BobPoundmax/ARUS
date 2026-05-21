import postgres from "postgres";

/** Idempotent: create native_usd_rates if missing. */
export async function ensureNativeUsdRatesTable(databaseUrl: string): Promise<void> {
  let url = databaseUrl.trim();
  if (!url.includes("sslmode=") && url.includes("render.com")) {
    url += url.includes("?") ? "&sslmode=require" : "?sslmode=require";
  }
  const sql = postgres(url, { max: 1 });
  try {
    await sql.unsafe(`
CREATE TABLE IF NOT EXISTS "native_usd_rates" (
  "chain_id" integer PRIMARY KEY NOT NULL,
  "native_symbol" text NOT NULL,
  "usd_per_native" numeric(24, 12) NOT NULL,
  "source" text NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
)`);
  } finally {
    await sql.end();
  }
}
