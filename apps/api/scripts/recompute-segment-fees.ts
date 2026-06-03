/**
 * One-off: recompute inflated LP fee metrics on closed chain-history segments.
 * Usage (from repo root): npx tsx apps/api/scripts/recompute-segment-fees.ts
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { eq } from "drizzle-orm";
import { createDb } from "../src/db/client.js";
import { positions } from "../src/db/schema.js";
import { loadEnv } from "../src/lib/env.js";
import { parseAutoRebalanceSettings } from "../src/services/uniswap/autoRebalance.js";
import { recomputeCorruptedSegmentFees } from "../src/services/positionPerformanceService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../../../.env") });

function normalizeDatabaseUrl(raw: string): string {
  let url = raw.trim();
  if (!url.includes("sslmode=") && url.includes("render.com")) {
    url += url.includes("?") ? "&sslmode=require" : "?sslmode=require";
  }
  return url;
}

async function main(): Promise<void> {
  const env = loadEnv();
  const db = createDb({ ...env, DATABASE_URL: normalizeDatabaseUrl(env.DATABASE_URL) });

  const rows = await db.select().from(positions);
  let updated = 0;
  let totalFixedSegments = 0;

  for (const row of rows) {
    const automation =
      row.automation && typeof row.automation === "object"
        ? (row.automation as Record<string, unknown>)
        : null;
    if (!automation || !parseAutoRebalanceSettings(automation).enabled) continue;
    if (!automation.positionChain) continue;

    const { automation: nextAutomation, fixedCount } = recomputeCorruptedSegmentFees(
      automation,
      row.chainId,
    );
    if (fixedCount === 0) continue;

    await db
      .update(positions)
      .set({ automation: nextAutomation })
      .where(eq(positions.id, row.id));

    updated += 1;
    totalFixedSegments += fixedCount;
    console.log(
      `fixed position ${row.id} (nft #${row.nftTokenId}): ${fixedCount} segment(s)`,
    );
  }

  console.log(`done: ${updated} position(s), ${totalFixedSegments} segment(s) recomputed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
