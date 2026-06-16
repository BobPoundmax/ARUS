/**
 * Production diagnostics — reads DATABASE_URL from repo .env (no secrets printed).
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const __dirname = dirname(fileURLToPath(import.meta.url));
const envPath = resolve(__dirname, "../../../.env");
const envText = readFileSync(envPath, "utf8");
const dbUrl = envText.match(/^DATABASE_URL=(.+)$/m)?.[1]?.trim();
if (!dbUrl) {
  console.error("DATABASE_URL not found in .env");
  process.exit(1);
}

const EXECUTOR = "0x24a089c54A49e7d7CEd14Ba85530762478f7a6A2".toLowerCase();

const sql = postgres(dbUrl, { ssl: "require", max: 1 });

const walletRows = await sql`
  SELECT w.id, w.user_id, w.mode, w.executor_address, w.revoked_at, u.telegram_username
  FROM wallets w
  JOIN users u ON u.id = w.user_id
  WHERE lower(w.executor_address) = ${EXECUTOR}
  ORDER BY w.created_at DESC
  LIMIT 3`;

console.log("=== WALLET ===");
console.log(JSON.stringify(walletRows, null, 2));

const userId = walletRows.find((r) => !r.revoked_at)?.user_id ?? walletRows[0]?.user_id;
if (!userId) {
  console.log("No wallet row for executor");
  await sql.end();
  process.exit(0);
}

const positions = await sql`
  SELECT id, chain_id, nft_token_id, status, created_at,
         automation->>'rebalanceInFlight' AS rebalance_in_flight,
         automation->'autoRebalance'->>'enabled' AS auto_rebalance
  FROM positions
  WHERE user_id = ${userId}
  ORDER BY created_at DESC
  LIMIT 20`;

console.log("\n=== POSITIONS (latest 20) ===");
console.log(JSON.stringify(positions, null, 2));

const jobs = await sql`
  SELECT j.id, j.type, j.status, j.attempts, j.max_attempts, j.last_error, j.updated_at,
         j.position_id, j.payload->>'source' AS source, j.payload->>'stage' AS saga_stage
  FROM jobs j
  WHERE j.user_id = ${userId}
  ORDER BY j.updated_at DESC
  LIMIT 30`;

console.log("\n=== JOBS (latest 30) ===");
console.log(JSON.stringify(jobs, null, 2));

const pendingJobs = await sql`
  SELECT type, status, count(*)::int AS cnt
  FROM jobs
  WHERE status IN ('pending', 'running')
  GROUP BY type, status`;

console.log("\n=== GLOBAL PENDING/RUNNING JOBS ===");
console.log(JSON.stringify(pendingJobs, null, 2));

const failedRecent = await sql`
  SELECT j.type, j.status, j.last_error, count(*)::int AS cnt
  FROM jobs j
  WHERE j.updated_at > now() - interval '7 days'
    AND j.status IN ('failed', 'dead')
  GROUP BY j.type, j.status, j.last_error
  ORDER BY cnt DESC
  LIMIT 25`;

console.log("\n=== FAILED JOBS LAST 7 DAYS (all users) ===");
console.log(JSON.stringify(failedRecent, null, 2));

const [credit] = await sql`
  SELECT COALESCE(SUM(amount::numeric), 0) AS usd_credit
  FROM account_ledger_entries WHERE user_id = ${userId}`;

console.log("\n=== USD CREDIT ===");
console.log(JSON.stringify(credit, null, 2));

const [billing] = await sql`
  SELECT billing_credit_paused, subscription_tier FROM profiles WHERE user_id = ${userId}`;

console.log("\n=== BILLING PROFILE ===");
console.log(JSON.stringify(billing, null, 2));

try {
  const clientLogs = await sql`
    SELECT location, message, hypothesis_id, data, created_at
    FROM client_debug_logs
    WHERE session_id = '529370'
    ORDER BY created_at DESC
    LIMIT 30`;
  console.log("\n=== CLIENT DEBUG LOGS (session 529370) ===");
  console.log(JSON.stringify(clientLogs, null, 2));
} catch {
  console.log("\n=== CLIENT DEBUG LOGS ===");
  console.log("(table not created yet — deploy API with /debug/client-log)");
}

await sql.end();
