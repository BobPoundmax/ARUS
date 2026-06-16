import { apiFetch } from "./api";

const DEBUG_SESSION_ID = "529370";
const LOCAL_INGEST = "http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a";

export function agentDebugLog(payload: {
  hypothesisId: string;
  location: string;
  message: string;
  data?: Record<string, unknown>;
  runId?: string;
}): void {
  const entry = {
    sessionId: DEBUG_SESSION_ID,
    runId: payload.runId ?? "pre-fix",
    hypothesisId: payload.hypothesisId,
    location: payload.location,
    message: payload.message,
    data: payload.data ?? {},
    timestamp: Date.now(),
  };

  fetch(LOCAL_INGEST, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": DEBUG_SESSION_ID },
    body: JSON.stringify(entry),
  }).catch(() => {});

  void apiFetch("/debug/client-log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(entry),
  }).catch(() => {});
}
