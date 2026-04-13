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
    if (webApp?.themeParams) applyTheme(webApp.themeParams);
  }, [webApp]);

  const user: TgUser | undefined = webApp?.initDataUnsafe?.user as TgUser | undefined;
  const initData: string | undefined = webApp?.initData;

  return { webApp, ready, user, initData };
}

/** Maps Telegram themeParams to --tg-theme-*; overrides ARUS fallbacks while the Mini App is open. */
function applyTheme(
  p: Partial<{
    bg_color: string;
    text_color: string;
    hint_color: string;
    link_color: string;
    button_color: string;
    button_text_color: string;
    secondary_bg_color: string;
  }>,
) {
  const root = document.documentElement;
  if (p.bg_color) root.style.setProperty("--tg-theme-bg-color", p.bg_color);
  if (p.text_color) root.style.setProperty("--tg-theme-text-color", p.text_color);
  if (p.hint_color) root.style.setProperty("--tg-theme-hint-color", p.hint_color);
  if (p.link_color) root.style.setProperty("--tg-theme-link-color", p.link_color);
  if (p.button_color) root.style.setProperty("--tg-theme-button-color", p.button_color);
  if (p.button_text_color)
    root.style.setProperty("--tg-theme-button-text-color", p.button_text_color);
  if (p.secondary_bg_color)
    root.style.setProperty("--tg-theme-secondary-bg-color", p.secondary_bg_color);
}
