import { useEffect, useRef } from "react";
import { apiFetch } from "../lib/api";

/** Sends `initData` to API once when running inside Telegram (cookie session). */
export function useTelegramSession(initData: string | undefined) {
  const sent = useRef(false);

  useEffect(() => {
    if (!initData || sent.current) return;
    sent.current = true;
    void (async () => {
      try {
        const res = await apiFetch("/auth/telegram", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ initData }),
        });
        if (!res.ok) {
          console.warn("auth/telegram failed", await res.text());
        }
      } catch (e) {
        console.warn("auth/telegram", e);
      }
    })();
  }, [initData]);
}
