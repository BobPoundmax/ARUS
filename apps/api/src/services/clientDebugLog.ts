import type { Db } from "../db/client.js";
import { sql } from "drizzle-orm";

let tableReady: Promise<void> | null = null;

async function ensureTable(db: Db): Promise<void> {
  if (!tableReady) {
    tableReady = db.execute(sql`
      CREATE TABLE IF NOT EXISTS client_debug_logs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid REFERENCES users(id) ON DELETE CASCADE,
        session_id text NOT NULL,
        run_id text,
        hypothesis_id text,
        location text NOT NULL,
        message text NOT NULL,
        data jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `).then(() => undefined);
  }
  await tableReady;
}

export async function insertClientDebugLog(
  db: Db,
  row: {
    userId: string;
    sessionId: string;
    runId?: string;
    hypothesisId?: string;
    location: string;
    message: string;
    data?: Record<string, unknown>;
  },
): Promise<void> {
  await ensureTable(db);
  await db.execute(sql`
    INSERT INTO client_debug_logs (user_id, session_id, run_id, hypothesis_id, location, message, data)
    VALUES (
      ${row.userId},
      ${row.sessionId},
      ${row.runId ?? null},
      ${row.hypothesisId ?? null},
      ${row.location},
      ${row.message},
      ${row.data ? JSON.stringify(row.data) : null}::jsonb
    )
  `);
}
