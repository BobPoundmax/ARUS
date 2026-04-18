import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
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
import { MiddleEllipsisCode } from "../components/MiddleEllipsisCode";

const DEFAULT_CHAIN_ID = 8453;
const SUPPORTED_UI_CHAIN_IDS = SUPPORTED_CHAIN_IDS as readonly number[];

function isSupportedChainId(value: number): boolean {
  return SUPPORTED_UI_CHAIN_IDS.includes(value);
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
  const nativeValue = nativeWei !== null ? formatNativeWei(nativeWei) : null;
  const lastKnownNativeWeiRef = useRef<string | null>(null);

  const applyNativeWei = useCallback((value: string | null) => {
    setNativeWei(value);
    if (value !== null) lastKnownNativeWeiRef.current = value;
  }, []);

  const clearNativeWei = useCallback(() => {
    setNativeWei(null);
    lastKnownNativeWeiRef.current = null;
  }, []);

  const loadBalance = useCallback(
    async (opts?: { forceRefresh?: boolean }) => {
      setBalanceState("loading");
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
        body: JSON.stringify({
          sessionId: "5f45ba",
          runId: "pre-fix",
          hypothesisId: "H4",
          location: "AppLayout.tsx:loadBalance:start",
          message: "loadBalance called",
          data: {
            forceRefresh: Boolean(opts?.forceRefresh),
            uiChainIdState: chainId,
            hasLastKnownNativeWei: lastKnownNativeWeiRef.current !== null,
          },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      try {
        const meRes = await apiFetch("/me");
        if (!meRes.ok) {
          const cachedWallet = readCachedPkWallet();
          // #region agent log
          fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
            body: JSON.stringify({
              sessionId: "5f45ba",
              runId: "pre-fix",
              hypothesisId: "H5",
              location: "AppLayout.tsx:loadBalance:me-not-ok",
              message: "me request failed",
              data: {
                meStatus: meRes.status,
                hasCachedWallet: Boolean(cachedWallet),
              },
              timestamp: Date.now(),
            }),
          }).catch(() => {});
          // #endregion
          if (meRes.status === 404) {
            try {
              const refreshed = await refreshNativeBalance(chainId);
              // #region agent log
              fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
                body: JSON.stringify({
                  sessionId: "5f45ba",
                  runId: "post-fix",
                  hypothesisId: "H10",
                  location: "AppLayout.tsx:loadBalance:me-404-refresh-fallback-success",
                  message: "refresh fallback after /me 404 succeeded",
                  data: {
                    chainId,
                    nativeWei: refreshed.nativeWei,
                    executorAddress: refreshed.executorAddress,
                  },
                  timestamp: Date.now(),
                }),
              }).catch(() => {});
              // #endregion
              if (cachedWallet?.mode) setWalletMode(cachedWallet.mode);
              setExecutorAddress(refreshed.executorAddress);
              if (refreshed.nativeWei !== null) {
                applyNativeWei(refreshed.nativeWei);
                setBalanceState("ready");
                return;
              }
            } catch {
              // #region agent log
              fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
                body: JSON.stringify({
                  sessionId: "5f45ba",
                  runId: "post-fix",
                  hypothesisId: "H10",
                  location: "AppLayout.tsx:loadBalance:me-404-refresh-fallback-error",
                  message: "refresh fallback after /me 404 failed",
                  data: {
                    chainId,
                  },
                  timestamp: Date.now(),
                }),
              }).catch(() => {});
              // #endregion
            }
          }
          if (cachedWallet) {
            setWalletMode(cachedWallet.mode);
            setExecutorAddress(cachedWallet.executorAddress);
            if (lastKnownNativeWeiRef.current !== null) {
              applyNativeWei(lastKnownNativeWeiRef.current);
              setBalanceState("ready");
              return;
            }
          }
          clearNativeWei();
          setBalanceState("error");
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
        // #region agent log
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
          body: JSON.stringify({
            sessionId: "5f45ba",
            runId: "pre-fix",
            hypothesisId: "H1",
            location: "AppLayout.tsx:loadBalance:me-ok",
            message: "resolved chain and wallet from /me",
            data: {
              selectedChainIdRaw,
              selectedChainId,
              hasWallet: Boolean(me.wallet),
              walletMode: me.wallet?.mode ?? null,
            },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
        setChainId(selectedChainId);
        if (!me.wallet) {
          writeCachedPkWallet(null);
          clearNativeWei();
          setWalletMode(null);
          setExecutorAddress(null);
          setBalanceState("no_wallet");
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
          // #region agent log
          fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
            body: JSON.stringify({
              sessionId: "5f45ba",
              runId: "pre-fix",
              hypothesisId: "H2",
              location: "AppLayout.tsx:loadBalance:balance-response",
              message: "native balance response received",
              data: {
                source: opts?.forceRefresh ? "refresh" : "get",
                requestedChainId: selectedChainId,
                responseChainId: balance.chainId,
                nativeWei: balance.nativeWei,
                updatedAt: balance.updatedAt,
              },
              timestamp: Date.now(),
            }),
          }).catch(() => {});
          // #endregion
          if (balance.nativeWei !== null) {
            applyNativeWei(balance.nativeWei);
            setBalanceState("ready");
            return;
          }

          try {
            const refreshed = await refreshNativeBalance(selectedChainId);
            if (refreshed.nativeWei !== null) {
              applyNativeWei(refreshed.nativeWei);
              setBalanceState("ready");
              return;
            }
          } catch {
            // Handled by fallback below.
          }

          if (lastKnownNativeWeiRef.current !== null) {
            applyNativeWei(lastKnownNativeWeiRef.current);
            setBalanceState("ready");
            return;
          }
          clearNativeWei();
          setBalanceState("error");
        } catch {
          // #region agent log
          fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
            body: JSON.stringify({
              sessionId: "5f45ba",
              runId: "pre-fix",
              hypothesisId: "H3",
              location: "AppLayout.tsx:loadBalance:balance-catch",
              message: "balance request/parse failed",
              data: {
                requestedChainId: selectedChainId,
                forceRefresh: Boolean(opts?.forceRefresh),
              },
              timestamp: Date.now(),
            }),
          }).catch(() => {});
          // #endregion
          // Keep wallet identity visible and preserve last known balance when possible.
          if (lastKnownNativeWeiRef.current !== null) {
            applyNativeWei(lastKnownNativeWeiRef.current);
            setBalanceState("ready");
            return;
          }
          clearNativeWei();
          setBalanceState("error");
        }
      } catch {
        // #region agent log
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
          body: JSON.stringify({
            sessionId: "5f45ba",
            runId: "pre-fix",
            hypothesisId: "H5",
            location: "AppLayout.tsx:loadBalance:outer-catch",
            message: "loadBalance failed before balance fetch",
            data: {
              forceRefresh: Boolean(opts?.forceRefresh),
            },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
        if (lastKnownNativeWeiRef.current !== null) {
          applyNativeWei(lastKnownNativeWeiRef.current);
          setBalanceState("ready");
          return;
        }
        clearNativeWei();
        setBalanceState("error");
      }
    },
    [applyNativeWei, clearNativeWei],
  );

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
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "5f45ba" },
        body: JSON.stringify({
          sessionId: "5f45ba",
          runId: "pre-fix",
          hypothesisId: "H4",
          location: "AppLayout.tsx:onChainChange:start",
          message: "chain switch requested",
          data: {
            previousChainId,
            nextChainId,
          },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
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
      <div
        className="card stack"
        style={{ margin: "0.5rem 1rem 0", border: "none", gap: "0.75rem" }}
      >
        {walletMode && executorAddress ? (
          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              gap: "0.35rem",
              width: "100%",
              minWidth: 0,
            }}
          >
            <span className="muted" style={{ flexShrink: 0 }}>
              {walletMode}
            </span>
            <MiddleEllipsisCode text={executorAddress} />
          </div>
        ) : null}
        <div className="row" style={{ alignItems: "flex-start", width: "100%", minWidth: 0 }}>
          <div style={{ minWidth: 0 }}>
            <div className="muted">{t("header.selectNetwork")}</div>
            <select
              value={String(chainId)}
              onChange={(event) => void onChainChange(event)}
              disabled={updatingChain}
            >
              {SUPPORTED_UI_CHAIN_IDS.map((id) => (
                <option key={id} value={id}>
                  {(CHAIN_REGISTRY[String(id)]?.name ?? `Chain ${id}`) + ` (${id})`}
                </option>
              ))}
            </select>
            {chainUpdateError && <div className="muted">{chainUpdateError}</div>}
          </div>
          <div style={{ textAlign: "right", flexShrink: 0 }}>
            <div className="muted">{t("header.balance")}</div>
            {balanceState === "loading" && <strong>{t("header.balanceLoading")}</strong>}
            {balanceState === "no_wallet" && <strong>{t("header.balanceNoWallet")}</strong>}
            {balanceState === "error" && <strong>{t("header.balanceError")}</strong>}
            {balanceState === "ready" && (
              <strong>
                {nativeValue} {native}
              </strong>
            )}
          </div>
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
