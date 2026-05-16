/**
 * One-off: ensure users.banned_at exists (idempotent).
 * Usage: from apps/api with DATABASE_URL in env (External + sslmode=require for Render).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import postgres from "postgres";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../../../.env") });

function connectionUrl(): string {
  const raw = process.env.DATABASE_URL?.trim();
  if (!raw) throw new Error("DATABASE_URL is not set");
  if (raw.includes("sslmode=")) return raw;
  const sep = raw.includes("?") ? "&" : "?";
  return `${raw}${sep}sslmode=require`;
}

async function main(): Promise<void> {
  const url = connectionUrl();
  const sql = postgres(url, { max: 1 });

  const before = await sql`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'banned_at'
  `;
  console.log("banned_at_before:", before.length > 0);

  await sql.unsafe(
    `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "banned_at" timestamp with time zone`,
  );

  const after = await sql`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'banned_at'
  `;
  console.log("banned_at_after:", after.length > 0);

  const hostHint = (() => {
    try {
      return new URL(url.replace(/^postgres:/, "http:")).hostname;
    } catch {
      return "(unknown)";
    }
  })();
  console.log("db_host:", hostHint);

  await sql.end();
  if (after.length === 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
