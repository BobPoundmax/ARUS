import postgres from "postgres";

/** Idempotent: add users.banned_at if missing (handles Drizzle journal drift). */
export async function ensureBannedAtColumn(databaseUrl: string): Promise<void> {
  let url = databaseUrl.trim();
  if (!url.includes("sslmode=") && url.includes("render.com")) {
    url += url.includes("?") ? "&sslmode=require" : "?sslmode=require";
  }
  const sql = postgres(url, { max: 1 });
  try {
    await sql.unsafe(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "banned_at" timestamp with time zone`,
    );
  } finally {
    await sql.end();
  }
}
