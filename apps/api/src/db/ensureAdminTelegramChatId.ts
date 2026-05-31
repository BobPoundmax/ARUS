import postgres from "postgres";

/** Idempotent: add profiles.admin_telegram_chat_id if missing. */
export async function ensureAdminTelegramChatIdColumn(databaseUrl: string): Promise<void> {
  let url = databaseUrl.trim();
  if (!url.includes("sslmode=") && url.includes("render.com")) {
    url += url.includes("?") ? "&sslmode=require" : "?sslmode=require";
  }
  const sql = postgres(url, { max: 1 });
  try {
    await sql.unsafe(
      `ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "admin_telegram_chat_id" bigint`,
    );
  } finally {
    await sql.end();
  }
}
