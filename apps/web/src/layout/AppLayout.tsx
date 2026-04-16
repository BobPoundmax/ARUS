import { useCallback, useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useTelegram } from "../hooks/useTelegram";
import {
  apiFetch,
  getNativeBalance,
  NATIVE_BALANCE_REFRESH_EVENT,
  refreshNativeBalance,
} from "../lib/api";

const CHAINS: { id: number; symbol: string }[] = [
  { id: 1, symbol: "ETH" },
  { id: 8453, symbol: "ETH" },
  { id: 10, symbol: "ETH" },
  { id: 42161, symbol: "ETH" },
  { id: 137, symbol: "MATIC" },
];

const DEFAULT_CHAIN_ID = 8453;

function formatNativeWei(wei: string): string {
  const value = BigInt(wei);
  const decimals = 10n ** 18n;
  const whole = value / decimals;
  const fracRaw = ((value % decimals) * 10000n) / decimals;
  const frac = fracRaw.toString().padStart(4, "0").replace(/0+$/, "");
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

export function AppLayout() {
  const { t, i18n } = useTranslation();
  const { user } = useTelegram();
  const [chainId, setChainId] = useState(DEFAULT_CHAIN_ID);
  const [nativeWei, setNativeWei] = useState<string | null>(null);
  const [balanceState, setBalanceState] = useState<"loading" | "ready" | "no_wallet" | "error">(
    "loading",
  );
  const native = CHAINS.find((c) => c.id === chainId)?.symbol ?? "?";
  const nativeValue = nativeWei ? formatNativeWei(nativeWei) : null;

  const loadBalance = useCallback(async (opts?: { forceRefresh?: boolean }) => {
    setBalanceState("loading");
    try {
      const meRes = await apiFetch("/me");
      if (!meRes.ok) {
        setNativeWei(null);
        setBalanceState("error");
        return;
      }
      const me = (await meRes.json()) as {
        profile?: { uiDefaultChainId?: number } | null;
        wallet?: { mode: string; executorAddress: string } | null;
      };
      const selectedChainId = me.profile?.uiDefaultChainId ?? DEFAULT_CHAIN_ID;
      setChainId(selectedChainId);
      if (!me.wallet) {
        setNativeWei(null);
        setBalanceState("no_wallet");
        return;
      }
      const balance = opts?.forceRefresh
        ? await refreshNativeBalance(selectedChainId)
        : await getNativeBalance(selectedChainId);
      if (balance.nativeWei === null) {
        const refreshed = await refreshNativeBalance(selectedChainId);
        setNativeWei(refreshed.nativeWei);
      } else {
        setNativeWei(balance.nativeWei);
      }
      setBalanceState("ready");
    } catch {
      setNativeWei(null);
      setBalanceState("error");
    }
  }, []);

  useEffect(() => {
    void loadBalance();
  }, [loadBalance]);

  useEffect(() => {
    const handler = () => {
      void loadBalance({ forceRefresh: true });
    };
    window.addEventListener(NATIVE_BALANCE_REFRESH_EVENT, handler);
    return () => window.removeEventListener(NATIVE_BALANCE_REFRESH_EVENT, handler);
  }, [loadBalance]);

  return (
    <div className="app-shell">
      <header className="app-header">
        <NavLink className="logo" to="/positions">
          {t("header.brand")}
        </NavLink>
        <nav className="app-nav">
          <NavLink
            to="/positions"
            className={({ isActive }) => (isActive ? "active" : "")}
          >
            {t("nav.positions")}
          </NavLink>
          <NavLink
            to="/settings"
            className={({ isActive }) => (isActive ? "active" : "")}
          >
            {t("nav.settings")}
          </NavLink>
        </nav>
      </header>
      <div className="card row" style={{ margin: "0.5rem 1rem 0", border: "none" }}>
        <div>
          <div className="muted">{t("header.chain")}</div>
          <strong>{chainId}</strong> ({native})
        </div>
        <div style={{ textAlign: "right" }}>
          <div className="muted">{t("header.balance")}</div>
          {balanceState === "loading" && <strong>{t("header.balanceLoading")}</strong>}
          {balanceState === "no_wallet" && <strong>{t("header.balanceNoWallet")}</strong>}
          {balanceState === "error" && <strong>{t("header.balanceError")}</strong>}
          {balanceState === "ready" && <strong>{nativeValue} {native}</strong>}
        </div>
      </div>
      {user && (
        <div className="muted" style={{ padding: "0 1rem" }}>
          {t("settings.telegram")}: @{user.username ?? user.id}
        </div>
      )}
      <main className="app-main">
        <Outlet />
      </main>
      <div style={{ padding: "0.75rem 1rem", fontSize: "0.75rem" }} className="muted">
        <label>
          {t("settings.language")}{" "}
          <select
            value={i18n.language.startsWith("ru") ? "ru" : "en"}
            onChange={(e) => void i18n.changeLanguage(e.target.value)}
          >
            <option value="en">English</option>
            <option value="ru">Русский</option>
          </select>
        </label>
      </div>
    </div>
  );
}
