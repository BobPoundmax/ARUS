import { useEffect, useRef } from "react";
import { apiFetch, notifySessionReady } from "../lib/api";

/** Sends `initData` to API once when running inside Telegram (cookie session). */
export function useTelegramSession(initData: string | undefined) {
  const inFlight = useRef(false);
  const done = useRef(false);

  useEffect(() => {
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
      body: JSON.stringify({
        sessionId: "5f45ba",
        runId: "post-fix",
        hypothesisId: "H13",
        location: "useTelegramSession:effect",
        message: "useTelegramSession effect fired",
        data: {
          hasInitData: Boolean(initData),
          initDataLength: initData?.length ?? 0,
          inFlight: inFlight.current,
          done: done.current,
          origin: typeof window !== "undefined" ? window.location.origin : null,
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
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
              if (!cancelled) notifySessionReady();
              return;
            }
            const body = await res.text();
            console.warn("auth/telegram failed", res.status, body);
            // #region agent log
            fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
              body: JSON.stringify({
                sessionId: "5f45ba",
                runId: "post-fix",
                hypothesisId: "H14",
                location: "useTelegramSession:auth-failed",
                message: "auth/telegram non-ok response body",
                data: {
                  attempt,
                  status: res.status,
                  contentType: res.headers.get("content-type"),
                  bodyPrefix: body.slice(0, 400),
                },
                timestamp: Date.now(),
              }),
            }).catch(() => {});
            // #endregion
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
