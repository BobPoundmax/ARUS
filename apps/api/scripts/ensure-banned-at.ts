/**
 * One-off: ensure users.banned_at exists (idempotent).
 * Usage: from apps/api with DATABASE_URL in env (External + sslmode=require for Render).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import postgres from "postgres";
import { ensureBannedAtColumn } from "../src/db/ensureBannedAt.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../../../.env") });

async function main(): Promise<void> {
  const raw = process.env.DATABASE_URL?.trim();
  if (!raw) throw new Error("DATABASE_URL is not set");
  let url = raw;
  if (!url.includes("sslmode=") && url.includes("render.com")) {
    url += url.includes("?") ? "&sslmode=require" : "?sslmode=require";
  }

  const sql = postgres(url, { max: 1 });
  const before = await sql`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'banned_at'
  `;
  console.log("banned_at_before:", before.length > 0);
  await sql.end();

  await ensureBannedAtColumn(raw);

  const sql2 = postgres(url, { max: 1 });
  const after = await sql2`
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
  await sql2.end();
  if (after.length === 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
