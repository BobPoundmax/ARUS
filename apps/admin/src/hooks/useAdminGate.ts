import { useEffect, useState } from "react";
import { apiFetch, setSessionBearerToken } from "../lib/api";

export type AdminGate =
  | { status: "loading" }
  | { status: "no_telegram" }
  | { status: "decoy" }
  | { status: "restricted" }
  | { status: "admin" };

export function useAdminGate(initData: string | undefined): AdminGate {
  const [gate, setGate] = useState<AdminGate>({ status: "loading" });

  useEffect(() => {
    if (!initData) {
      setGate({ status: "no_telegram" });
      return;
    }

    let cancelled = false;

    void (async () => {
      try {
        const res = await apiFetch("/admin/auth/telegram", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ initData }),
        });
        if (cancelled) return;

        // #region agent log
        if (!res.ok) {
          void fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1239ed" },
            body: JSON.stringify({
              sessionId: "1239ed",
              hypothesisId: "H4b",
              location: "useAdminGate.ts",
              message: "admin_auth_http_response",
              data: { status: res.status, ok: res.ok },
              timestamp: Date.now(),
            }),
          }).catch(() => {});
        }
        // #endregion

        if (res.status === 403) {
          const text = await res.text();
          let err = "";
          try {
            err = (JSON.parse(text) as { error?: string }).error ?? "";
          } catch {
            err = "";
          }
          if (err === "admin_forbidden") {
            setGate({ status: "decoy" });
            return;
          }
          if (err === "access_restricted") {
            setGate({ status: "restricted" });
            return;
          }
          setGate({ status: "decoy" });
          return;
        }

        if (!res.ok) {
          setGate({ status: "decoy" });
          return;
        }

        const payload = (await res.json()) as { accessToken?: string };
        if (typeof payload.accessToken === "string" && payload.accessToken.length > 0) {
          setSessionBearerToken(payload.accessToken);
        }
        setGate({ status: "admin" });
      } catch {
        if (!cancelled) setGate({ status: "decoy" });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [initData]);

  return gate;
}
