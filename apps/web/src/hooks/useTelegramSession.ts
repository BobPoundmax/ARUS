import { useEffect, useRef } from "react";
import { apiFetch, notifySessionReady, setSessionBearerToken } from "../lib/api";

/** Sends `initData` to API once when running inside Telegram (cookie session). */
export function useTelegramSession(initData: string | undefined) {
  const inFlight = useRef(false);
  const done = useRef(false);

  useEffect(() => {
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "3edf85" },
      body: JSON.stringify({
        sessionId: "3edf85",
        runId: "pre-fix",
        hypothesisId: "H3",
        location: "apps/web/src/hooks/useTelegramSession.ts:10",
        message: "useTelegramSession effect start",
        data: {
          hasInitData: Boolean(initData),
          initDataLength: initData?.length ?? 0,
          inFlight: inFlight.current,
          done: done.current,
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
            // #region agent log
            fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "3edf85" },
              body: JSON.stringify({
                sessionId: "3edf85",
                runId: "pre-fix",
                hypothesisId: "H1",
                location: "apps/web/src/hooks/useTelegramSession.ts:25",
                message: "auth telegram response",
                data: {
                  attempt,
                  ok: res.ok,
                  status: res.status,
                  cancelled,
                },
                timestamp: Date.now(),
              }),
            }).catch(() => {});
            // #endregion
            if (res.ok) {
              try {
                const payload = (await res.clone().json()) as { accessToken?: string };
                if (typeof payload.accessToken === "string" && payload.accessToken.length > 0) {
                  setSessionBearerToken(payload.accessToken);
                }
              } catch {
                /* ignore; cookie auth may still work */
              }
              done.current = true;
              if (!cancelled) notifySessionReady();
              return;
            }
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
