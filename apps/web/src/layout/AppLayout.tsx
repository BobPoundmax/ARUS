import { useCallback, useEffect, useState, type ChangeEvent } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { CHAIN_REGISTRY, SUPPORTED_CHAIN_IDS } from "@arus/contracts";
import { useTelegram } from "../hooks/useTelegram";
import {
  apiFetch,
  getNativeBalance,
  NATIVE_BALANCE_REFRESH_EVENT,
  patchMe,
  refreshNativeBalance,
  SESSION_READY_EVENT,
} from "../lib/api";
import { readCachedPkWallet, writeCachedPkWallet } from "../lib/walletCache";

const DEFAULT_CHAIN_ID = 8453;
const SUPPORTED_UI_CHAIN_IDS = SUPPORTED_CHAIN_IDS as readonly number[];

function isSupportedChainId(value: number): boolean {
  return SUPPORTED_UI_CHAIN_IDS.includes(value);
}

function shortenAddress(address: string): string {
  // 0x1234...abcd (keep `0x` prefix if present)
  const a = address.startsWith("0x") || address.startsWith("0X") ? address.slice(2) : address;
  if (a.length < 10) return address;
  return `${address.slice(0, 2)}${a.slice(0, 4)}...${a.slice(-4)}`;
}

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
  const [walletMode, setWalletMode] = useState<string | null>(null);
  const [executorAddress, setExecutorAddress] = useState<string | null>(null);
  const [balanceState, setBalanceState] = useState<"loading" | "ready" | "no_wallet" | "error">(
    "loading",
  );
  const [updatingChain, setUpdatingChain] = useState(false);
  const [chainUpdateError, setChainUpdateError] = useState<string | null>(null);
  const chainMeta = CHAIN_REGISTRY[String(chainId)];
  const native = chainMeta?.nativeSymbol ?? "?";
  const nativeValue = nativeWei ? formatNativeWei(nativeWei) : null;

  const loadBalance = useCallback(async (opts?: { forceRefresh?: boolean }) => {
    setBalanceState("loading");
    try {
      const meRes = await apiFetch("/me");
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
        body: JSON.stringify({
          sessionId: "81007e",
          runId: "pk-connect-debug-pre-fix",
          hypothesisId: "H3",
          location: "apps/web/src/layout/AppLayout.tsx:loadBalance:me",
          message: "Fetched /me in header balance loader",
          data: {
            ok: meRes.ok,
            status: meRes.status,
            forceRefresh: Boolean(opts?.forceRefresh),
          },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      if (!meRes.ok) {
        const cachedWallet = readCachedPkWallet();
        if (cachedWallet) {
          setWalletMode(cachedWallet.mode);
          setExecutorAddress(cachedWallet.executorAddress);
        }
        setNativeWei(null);
        setBalanceState("error");
        // #region agent log
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
          body: JSON.stringify({
            sessionId: "81007e",
            runId: "post-fix",
            hypothesisId: "H12",
            location: "apps/web/src/layout/AppLayout.tsx:loadBalance:meFallback",
            message: "Applied cached wallet in header after /me failure",
            data: {
              status: meRes.status,
              hasCachedWallet: Boolean(cachedWallet),
            },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
        return;
      }
      const me = (await meRes.json()) as {
        profile?: { uiDefaultChainId?: number } | null;
        wallet?: { mode: string; executorAddress: string } | null;
      };
      const selectedChainIdRaw = me.profile?.uiDefaultChainId ?? DEFAULT_CHAIN_ID;
      const selectedChainId = isSupportedChainId(selectedChainIdRaw)
        ? selectedChainIdRaw
        : DEFAULT_CHAIN_ID;
      setChainId(selectedChainId);
      if (!me.wallet) {
        writeCachedPkWallet(null);
        setNativeWei(null);
        setWalletMode(null);
        setExecutorAddress(null);
        setBalanceState("no_wallet");
        // #region agent log
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
          body: JSON.stringify({
            sessionId: "81007e",
            runId: "pk-connect-debug-pre-fix",
            hypothesisId: "H3",
            location: "apps/web/src/layout/AppLayout.tsx:loadBalance:noWallet",
            message: "Header switched to no_wallet state from /me response",
            data: {
              selectedChainId,
            },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
        return;
      }
      if (me.wallet.mode === "pk") {
        writeCachedPkWallet({ mode: "pk", executorAddress: me.wallet.executorAddress });
      } else {
        writeCachedPkWallet(null);
      }
      setWalletMode(me.wallet.mode);
      setExecutorAddress(me.wallet.executorAddress);

      try {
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
        // Keep wallet identity visible even if balance RPC/storage fetch fails.
        setNativeWei(null);
        setBalanceState("error");
        // #region agent log
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
          body: JSON.stringify({
            sessionId: "81007e",
            runId: "pk-connect-debug-pre-fix",
            hypothesisId: "H5",
            location: "apps/web/src/layout/AppLayout.tsx:loadBalance:balanceError",
            message: "Balance fetch failed while wallet exists",
            data: {
              selectedChainId,
              walletMode: me.wallet.mode,
              hasExecutorAddress: Boolean(me.wallet.executorAddress),
            },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
      }
    } catch {
      setNativeWei(null);
      setBalanceState("error");
    }
  }, []);

  const onChainChange = useCallback(
    async (event: ChangeEvent<HTMLSelectElement>) => {
      const nextChainId = Number(event.target.value);
      if (!Number.isInteger(nextChainId) || !isSupportedChainId(nextChainId) || nextChainId === chainId) {
        return;
      }
      const previousChainId = chainId;
      setChainId(nextChainId);
      setUpdatingChain(true);
      setChainUpdateError(null);
      try {
        await patchMe({ uiDefaultChainId: nextChainId });
        await loadBalance({ forceRefresh: true });
      } catch (error) {
        setChainId(previousChainId);
        const message = error instanceof Error && error.message ? error.message : t("header.chainUpdateError");
        setChainUpdateError(message);
      } finally {
        setUpdatingChain(false);
      }
    },
    [chainId, loadBalance, t],
  );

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

  useEffect(() => {
    const handler = () => {
      void loadBalance({ forceRefresh: true });
    };
    window.addEventListener(SESSION_READY_EVENT, handler);
    return () => window.removeEventListener(SESSION_READY_EVENT, handler);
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
          <div className="muted">{t("header.selectNetwork")}</div>
          <select value={String(chainId)} onChange={(event) => void onChainChange(event)} disabled={updatingChain}>
            {SUPPORTED_UI_CHAIN_IDS.map((id) => (
              <option key={id} value={id}>
                {(CHAIN_REGISTRY[String(id)]?.name ?? `Chain ${id}`) + ` (${id})`}
              </option>
            ))}
          </select>
          {chainUpdateError && <div className="muted">{chainUpdateError}</div>}
        </div>
        <div style={{ textAlign: "right" }}>
          {walletMode && executorAddress ? (
            <div className="muted" style={{ marginBottom: "0.25rem" }}>
              {walletMode}
              {" · "}
              <code style={{ wordBreak: "break-all" }}>{shortenAddress(executorAddress)}</code>
            </div>
          ) : null}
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
