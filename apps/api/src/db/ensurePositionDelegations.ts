import postgres from "postgres";

/** Idempotent: create position_delegations if missing (handles Drizzle journal drift). */
export async function ensurePositionDelegationsTable(databaseUrl: string): Promise<void> {
  let url = databaseUrl.trim();
  if (!url.includes("sslmode=") && url.includes("render.com")) {
    url += url.includes("?") ? "&sslmode=require" : "?sslmode=require";
  }
  const sql = postgres(url, { max: 1 });
  try {
    await sql.unsafe(`
CREATE TABLE IF NOT EXISTS "position_delegations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "position_id" uuid NOT NULL REFERENCES "positions"("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "chain_id" integer NOT NULL,
  "delegate_address" text NOT NULL,
  "on_chain_delegation_id" text NOT NULL,
  "nft_token_id" text NOT NULL,
  "token0" text NOT NULL,
  "token1" text NOT NULL,
  "fee" integer NOT NULL,
  "max_spend0" text NOT NULL,
  "max_spend1" text NOT NULL,
  "spent0" text NOT NULL DEFAULT '0',
  "spent1" text NOT NULL DEFAULT '0',
  "status" text NOT NULL DEFAULT 'active',
  "granted_at" timestamp with time zone DEFAULT now() NOT NULL,
  "revoked_at" timestamp with time zone
)`);
    await sql.unsafe(`
CREATE UNIQUE INDEX IF NOT EXISTS "position_delegations_active_position_uidx"
  ON "position_delegations" ("position_id")
  WHERE "status" = 'active'`);
  } finally {
    await sql.end();
  }
}
