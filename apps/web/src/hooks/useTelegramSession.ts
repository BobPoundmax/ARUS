import { useEffect, useRef } from "react";
import { apiFetch, notifySessionReady } from "../lib/api";

/** Sends `initData` to API once when running inside Telegram (cookie session). */
export function useTelegramSession(initData: string | undefined) {
  const inFlight = useRef(false);
  const done = useRef(false);

  useEffect(() => {
    if (!initData || inFlight.current || done.current) return;
    inFlight.current = true;
    let cancelled = false;

    void (async () => {
      const maxAttempts = 3;
      try {
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          let shouldRetry = false;
          try {
            const res = await apiFetch("/auth/telegram", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ initData }),
            });
            if (res.ok) {
              done.current = true;
              // #region agent log
              fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "2afcf7" },
                body: JSON.stringify({
                  sessionId: "2afcf7",
                  runId: "repro-1",
                  hypothesisId: "H2",
                  location: "useTelegramSession.ts:auth",
                  message: "telegram auth ok",
                  data: { attempt },
                  timestamp: Date.now(),
                }),
              }).catch(() => {});
              // #endregion
              if (!cancelled) notifySessionReady();
              return;
            }
            // #region agent log
            fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "2afcf7" },
              body: JSON.stringify({
                sessionId: "2afcf7",
                runId: "repro-1",
                hypothesisId: "H2",
                location: "useTelegramSession.ts:auth",
                message: "telegram auth failed",
                data: { attempt, status: res.status },
                timestamp: Date.now(),
              }),
            }).catch(() => {});
            // #endregion
            const body = await res.text();
            console.warn("auth/telegram failed", res.status, body);
            shouldRetry = res.status === 429 || res.status >= 500;
          } catch (e) {
            console.warn("auth/telegram", e);
            shouldRetry = true;
          }

          if (!shouldRetry || attempt === maxAttempts || cancelled) return;
          const delayMs = 300 * 2 ** (attempt - 1);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      } finally {
        inFlight.current = false;
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [initData]);
}
