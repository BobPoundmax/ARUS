import postgres from "postgres";

/** Idempotent: add users.telegram_username if missing (handles Drizzle journal drift). */
export async function ensureTelegramUsernameColumn(databaseUrl: string): Promise<void> {
  let url = databaseUrl.trim();
  if (!url.includes("sslmode=") && url.includes("render.com")) {
    url += url.includes("?") ? "&sslmode=require" : "?sslmode=require";
  }
  const sql = postgres(url, { max: 1 });
  try {
    await sql.unsafe(`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "telegram_username" text`);
  } finally {
    await sql.end();
  }
}
