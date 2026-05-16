import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const INGEST =
  "http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a";
const SESSION_ID = "1239ed";

/** Repo root `debug-1239ed.log` from `apps/api/src/debug/*.ts`. */
const DEBUG_LOG_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "debug-1239ed.log",
);

export function agentDebugLog(payload: Record<string, unknown>): void {
  const obj = {
    sessionId: SESSION_ID,
    timestamp: Date.now(),
    ...payload,
  };
  const line = JSON.stringify(obj) + "\n";
  console.info(`[agent-debug] ${line.trim()}`);
  try {
    fs.appendFileSync(DEBUG_LOG_PATH, line);
  } catch {
    /* e.g. read-only filesystem on Render */
  }
  void fetch(INGEST, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Debug-Session-Id": SESSION_ID,
    },
    body: JSON.stringify(obj),
  }).catch(() => {});
}
