import { useEffect, useMemo, useState } from "react";

type TgUser = { id: number; first_name?: string; username?: string };

/** Telegram WebApp bridge — safe outside Telegram (dev). */
export function useTelegram() {
  const [ready, setReady] = useState(false);

  type MiniWindow = {
    Telegram?: {
      WebApp?: {
        ready: () => void;
        expand: () => void;
        openLink?: (url: string, options?: { try_instant_view?: boolean }) => void;
        initData?: string;
        themeParams?: Record<string, string>;
        initDataUnsafe?: { user?: TgUser };
      };
    };
  };

  const webApp = useMemo(
    () => (typeof window !== "undefined" ? (window as unknown as MiniWindow).Telegram?.WebApp : undefined),
    [],
  );

  useEffect(() => {
    webApp?.ready();
    webApp?.expand();
    setReady(true);
  }, [webApp]);

  const user: TgUser | undefined = webApp?.initDataUnsafe?.user as TgUser | undefined;
  const initData: string | undefined = webApp?.initData;

  return { webApp, ready, user, initData };
}
