import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { NavLink, Outlet, Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { SUPPORTED_CHAIN_IDS } from "@arus/contracts";
import { useRegistryNetworks } from "../hooks/useRegistry";
import { useTelegram } from "../hooks/useTelegram";
import {
  apiFetch,
  getNativeBalance,
  NATIVE_BALANCE_REFRESH_EVENT,
  notifyMeSynced,
  patchMe,
  refreshNativeBalance,
  SESSION_READY_EVENT,
} from "../lib/api";
import { writeCachedPkWallet } from "../lib/walletCache";
import { MiddleEllipsisCode } from "../components/MiddleEllipsisCode";
import { formatUsdCreditHeader2dp } from "../lib/billingFormat";
import {
  formatFeePercent,
  formatSlotsLabel,
  type HeaderSubscriptionStats,
} from "../lib/subscriptionHeaderFormat";

const DEFAULT_CHAIN_ID = 8453;

const DEFAULT_SUBSCRIPTION: HeaderSubscriptionStats = {
  tier: "free",
  maxSlots: 1,
  slotsUsed: 0,
  feePercent: "10",
};

function parseMeSubscription(raw: unknown): HeaderSubscriptionStats {
  if (!raw || typeof raw !== "object") return DEFAULT_SUBSCRIPTION;
  const o = raw as Record<string, unknown>;
  const tier = typeof o.tier === "string" ? o.tier : "free";
  const maxSlots =
    o.maxSlots === null || o.maxSlots === undefined
      ? tier === "unlimited"
        ? null
        : DEFAULT_SUBSCRIPTION.maxSlots
      : typeof o.maxSlots === "number"
        ? o.maxSlots
        : DEFAULT_SUBSCRIPTION.maxSlots;
  const slotsUsed = typeof o.slotsUsed === "number" ? o.slotsUsed : 0;
  const feePercent = formatFeePercent(
    typeof o.feePercent === "string" ? o.feePercent : undefined,
    typeof o.feeBps === "string" ? o.feeBps : undefined,
  );
  return { tier, maxSlots, slotsUsed, feePercent };
}

function isSupportedChainId(value: number, supported: readonly number[]): boolean {
  return supported.includes(value);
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
  const { data: registryNetworks } = useRegistryNetworks();
  const supportedChainIds = useMemo(
    () =>
      registryNetworks?.length
        ? registryNetworks.map((n) => n.chainId)
        : ([...SUPPORTED_CHAIN_IDS] as number[]),
    [registryNetworks],
  );
  const chainNameById = useMemo(() => {
    const m = new Map<number, string>();
    for (const n of registryNetworks ?? []) {
      m.set(n.chainId, n.name);
    }
    return m;
  }, [registryNetworks]);
  const [chainId, setChainId] = useState(DEFAULT_CHAIN_ID);
  const [nativeWei, setNativeWei] = useState<string | null>(null);
  const [usdCreditBalance, setUsdCreditBalance] = useState<string | null>(null);
  const [subscription, setSubscription] = useState<HeaderSubscriptionStats>(DEFAULT_SUBSCRIPTION);
  const [billingCreditPaused, setBillingCreditPaused] = useState(false);
  const [executorAddress, setExecutorAddress] = useState<string | null>(null);
  const [balanceState, setBalanceState] = useState<"loading" | "ready" | "no_wallet" | "error">(
    "loading",
  );
  const [updatingChain, setUpdatingChain] = useState(false);
  const [chainUpdateError, setChainUpdateError] = useState<string | null>(null);
  const native =
    registryNetworks?.find((n) => n.chainId === chainId)?.nativeSymbol ?? "?";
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
      try {
        const meRes = await apiFetch("/me");
        if (!meRes.ok) {
          writeCachedPkWallet(null);
          setExecutorAddress(null);
          clearNativeWei();
          setUsdCreditBalance(null);
          setSubscription(DEFAULT_SUBSCRIPTION);
          setBalanceState("error");
          return;
        }
        const me = (await meRes.json()) as {
          profile?: { uiDefaultChainId?: number } | null;
          wallet?: { mode: string; executorAddress: string } | null;
          billing?: { usdCreditBalance: string; creditPaused?: boolean };
          subscription?: Record<string, unknown>;
        };
        setUsdCreditBalance(me.billing?.usdCreditBalance ?? null);
        setSubscription(parseMeSubscription(me.subscription));
        setBillingCreditPaused(me.billing?.creditPaused === true);
        const selectedChainIdRaw = me.profile?.uiDefaultChainId ?? DEFAULT_CHAIN_ID;
        const selectedChainId = isSupportedChainId(selectedChainIdRaw, supportedChainIds)
          ? selectedChainIdRaw
          : DEFAULT_CHAIN_ID;
        // #region agent log
        fetch('http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'abe6cc'},body:JSON.stringify({sessionId:'abe6cc',location:'AppLayout.tsx:setChainId',message:'setChainId in loadBalance',data:{selectedChainId,selectedChainIdRaw,DEFAULT_CHAIN_ID},timestamp:Date.now(),hypothesisId:'E'})}).catch(()=>{});
        // #endregion
        setChainId(selectedChainId);
        if (!me.wallet) {
          writeCachedPkWallet(null);
          clearNativeWei();
          setExecutorAddress(null);
          setBalanceState("no_wallet");
          // #region agent log
          fetch('http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'abe6cc'},body:JSON.stringify({sessionId:'abe6cc',location:'AppLayout.tsx:loadBalance-noWallet',message:'notifyMeSynced from loadBalance (no wallet)',data:{},timestamp:Date.now(),hypothesisId:'B'})}).catch(()=>{});
          // #endregion
          notifyMeSynced();
          return;
        }
        if (me.wallet.mode === "pk") {
          writeCachedPkWallet({ mode: "pk", executorAddress: me.wallet.executorAddress });
        } else {
          writeCachedPkWallet(null);
        }
        setExecutorAddress(me.wallet.executorAddress);
        // #region agent log
        fetch('http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'abe6cc'},body:JSON.stringify({sessionId:'abe6cc',location:'AppLayout.tsx:loadBalance-wallet',message:'notifyMeSynced from loadBalance (wallet present)',data:{executorAddress:me.wallet.executorAddress.slice(0,10)},timestamp:Date.now(),hypothesisId:'B'})}).catch(()=>{});
        // #endregion
        notifyMeSynced();

        try {
          const balance = opts?.forceRefresh
            ? await refreshNativeBalance(selectedChainId)
            : await getNativeBalance(selectedChainId);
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
          if (lastKnownNativeWeiRef.current !== null) {
            applyNativeWei(lastKnownNativeWeiRef.current);
            setBalanceState("ready");
            return;
          }
          clearNativeWei();
          setBalanceState("error");
        }
      } catch {
        if (lastKnownNativeWeiRef.current !== null) {
          applyNativeWei(lastKnownNativeWeiRef.current);
          setBalanceState("ready");
          return;
        }
        clearNativeWei();
        setBalanceState("error");
      }
    },
    [applyNativeWei, clearNativeWei, supportedChainIds],
  );

  const onChainChange = useCallback(
    async (event: ChangeEvent<HTMLSelectElement>) => {
      const nextChainId = Number(event.target.value);
      if (
        !Number.isInteger(nextChainId) ||
        !isSupportedChainId(nextChainId, supportedChainIds) ||
        nextChainId === chainId
      ) {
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
    [chainId, loadBalance, supportedChainIds, t],
  );

  useEffect(() => {
    // #region agent log
    fetch('http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'abe6cc'},body:JSON.stringify({sessionId:'abe6cc',location:'AppLayout.tsx:mount-loadBalance',message:'loadBalance called from mount effect',data:{},timestamp:Date.now(),hypothesisId:'E'})}).catch(()=>{});
    // #endregion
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
      // #region agent log
      fetch('http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a',{method:'POST',headers:{'Content-Type':'application/json','X-Debug-Session-Id':'abe6cc'},body:JSON.stringify({sessionId:'abe6cc',location:'AppLayout.tsx:SESSION_READY handler',message:'SESSION_READY received in AppLayout → loadBalance',data:{},timestamp:Date.now(),hypothesisId:'B'})}).catch(()=>{});
      // #endregion
      void loadBalance({ forceRefresh: true });
    };
    window.addEventListener(SESSION_READY_EVENT, handler);
    return () => window.removeEventListener(SESSION_READY_EVENT, handler);
  }, [loadBalance]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void loadBalance({ forceRefresh: true });
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [loadBalance]);

  const tierBadge = t(`subscription.tierBadge.${subscription.tier}`, {
    defaultValue: subscription.tier.toUpperCase(),
  });
  const slotsLabel = formatSlotsLabel(subscription.slotsUsed, subscription.maxSlots);
  const planStatsTitle = t("header.planStatsTitle", {
    tier: tierBadge,
    slots: slotsLabel,
    fee: subscription.feePercent,
  });

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header-top">
          <div className="app-header-brand-row">
            <NavLink className="logo" to="/positions">
              {t("header.brand")}
            </NavLink>
            <div className="header-usd-credits-group">
              <Link
                className="header-usd-credits"
                to="/billing"
                title={t("header.usdCreditsTitle")}
              >
                {t("header.usdCreditsAmount", { amount: formatUsdCreditHeader2dp(usdCreditBalance) })}
              </Link>
              <Link
                className="header-top-up-btn"
                to="/billing"
                aria-label={t("header.topUpButton")}
                title={t("header.topUpButton")}
              >
                <svg className="header-top-up-btn-icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
              </Link>
            </div>
          </div>
          <Link className="header-plan-badge" to="/billing" title={planStatsTitle}>
            <span className="header-plan-tier">{tierBadge}</span>
            <span className="header-plan-stats">
              {t("header.planStats", { slots: slotsLabel, fee: subscription.feePercent })}
            </span>
          </Link>
        </div>
        <nav className="app-nav">
          <div className="app-nav-left">
            <NavLink
              to="/positions"
              className={({ isActive }) => (isActive ? "active" : "")}
            >
              {t("nav.positions")}
            </NavLink>
          </div>
          <div className="app-nav-right">
            <NavLink
              to="/chain-history"
              className={({ isActive }) => (isActive ? "active" : "")}
            >
              {t("nav.chainHistory")}
            </NavLink>
            <NavLink
              to="/settings"
              className={({ isActive }) => (isActive ? "active" : "")}
            >
              {t("nav.settings")}
            </NavLink>
          </div>
        </nav>
      </header>
      <div
        className="card stack"
        style={{ margin: "0.5rem 1rem 0", border: "none", gap: "0.75rem" }}
      >
        {user && (
          <div className="muted">
            {t("settings.telegram")}: @{user.username ?? user.id}
          </div>
        )}
        {executorAddress ? (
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
              pk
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
              {supportedChainIds.map((id) => (
                <option key={id} value={id}>
                  {(chainNameById.get(id) ?? `Chain ${id}`) + ` (${id})`}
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
      <main className="app-main">
        {billingCreditPaused ? (
          <div className="billing-paused-banner" role="status">
            {t("positions.list.billingCreditPausedBanner")}{" "}
            <Link to="/billing">{t("header.topUpButton")}</Link>
          </div>
        ) : null}
        <Outlet context={{ chainId }} />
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
