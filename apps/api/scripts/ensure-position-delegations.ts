/**
 * Idempotent: ensure position_delegations exists (same SQL as drizzle/0006).
 * Usage: DATABASE_URL=... npx tsx apps/api/scripts/ensure-position-delegations.ts
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { ensurePositionDelegationsTable } from "../src/db/ensurePositionDelegations.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../..");
dotenv.config({ path: path.join(root, ".env") });
dotenv.config({ path: path.join(root, ".env.local") });

const raw = process.env.DATABASE_URL?.trim();
if (!raw) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

await ensurePositionDelegationsTable(raw);
console.log("position_delegations table OK");
