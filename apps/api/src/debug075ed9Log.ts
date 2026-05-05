import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const LOG_PATH = path.join(dir, "../../../debug-075ed9.log");

/** NDJSON to workspace debug-075ed9.log (session 075ed9). No secrets/PII. */
export function log075ed9(entry: Record<string, unknown>) {
  try {
    const line =
      JSON.stringify({
        sessionId: "075ed9",
        timestamp: Date.now(),
        ...entry,
      }) + "\n";
    fs.appendFileSync(LOG_PATH, line);
  } catch {
    /* ignore */
  }
}
