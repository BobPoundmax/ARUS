import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { privateKeyToAccount } from "viem/accounts";
import { useTelegram } from "../hooks/useTelegram";
import { useSetSubscriptionAutoRenew, useSubscription } from "../hooks/useSubscriptionQueries";
import {
  apiFetch,
  notifyNativeBalanceRefresh,
  readApiErrorBody,
  refreshNativeBalance,
  SESSION_READY_EVENT,
  waitUntilMeAuthorized,
} from "../lib/api";
import { writeCachedPkWallet } from "../lib/walletCache";
import { MiddleEllipsisCode } from "../components/MiddleEllipsisCode";
import { getWcFirstAccount, initWcProvider, requestWcSessionJson } from "../lib/walletconnect";

type MeWallet = { mode: string; executorAddress: string } | null;
type MeProfile = { uiDefaultChainId?: number } | null;
type SavePkResponse = { executorAddress?: string; nativeBalanceRefreshed?: boolean; ok?: boolean };

function normalizePrivateKeyInput(raw: string): `0x${string}` | null {
  const s = raw.trim();
  const hex = s.startsWith("0x") || s.startsWith("0X") ? s.slice(2) : s;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  return `0x${hex.toLowerCase()}` as `0x${string}`;
}

export function SettingsPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useTelegram();
  const [pk, setPk] = useState("");
  const [pkAccepted, setPkAccepted] = useState(false);
  const [pkStatus, setPkStatus] = useState<string | null>(null);
  const [wallet, setWallet] = useState<MeWallet>(null);
  const [meLoading, setMeLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [wcStatus, setWcStatus] = useState<string | null>(null);
  const [uiChainId, setUiChainId] = useState(8453);
  const [subscriptionStatus, setSubscriptionStatus] = useState<string | null>(null);
  const subQ = useSubscription(!meLoading);
  const autoRenewM = useSetSubscriptionAutoRenew();

  useEffect(() => {
    if (location.hash === "#account-credits") {
      navigate("/billing", { replace: true });
    }
  }, [location.hash, navigate]);

  const refreshMe = useCallback(async () => {
    setMeLoading(true);
    try {
      const res = await apiFetch("/me");
      if (!res.ok) {
        writeCachedPkWallet(null);
        setWallet(null);
        setUiChainId(8453);
        return { wallet: null, chainId: 8453 };
      }
      const data = (await res.json()) as { wallet: MeWallet; profile: MeProfile };
      setWallet(data.wallet);
      if (data.wallet?.mode === "pk") {
        writeCachedPkWallet({ mode: "pk", executorAddress: data.wallet.executorAddress });
      } else {
        writeCachedPkWallet(null);
      }
      const chainId = data.profile?.uiDefaultChainId ?? 8453;
      setUiChainId(chainId);
      return { wallet: data.wallet, chainId };
    } finally {
      setMeLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  useEffect(() => {
    const handler = () => {
      void refreshMe();
    };
    window.addEventListener(SESSION_READY_EVENT, handler);
    return () => window.removeEventListener(SESSION_READY_EVENT, handler);
  }, [refreshMe]);

  const isPkConnected = wallet?.mode === "pk";
  const showWalletSetup = !meLoading && !wallet && !isPkConnected;

  useEffect(() => {
    if (wallet?.mode === "pk") setWcStatus(null);
  }, [wallet]);

  async function submitPk() {
    setPkStatus(null);
    setBusy(true);
    let shouldNotifyBalanceRefresh = false;
    try {
      let res = await apiFetch("/wallet/pk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ privateKey: pk }),
      });
      if (res.status === 401) {
        setPkStatus(t("settings.sessionWait"));
        const sessionOk = await waitUntilMeAuthorized(22_000);
        if (!sessionOk) {
          setPkStatus(t("settings.sessionWaitTimeout"));
          return;
        }
        setPkStatus(null);
        res = await apiFetch("/wallet/pk", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ privateKey: pk }),
        });
      }
      if (!res.ok) {
        setPkStatus(await readApiErrorBody(res));
        return;
      }
      const responseBodyPreview = await res.text();
      let saveData: SavePkResponse | null = null;
      if (responseBodyPreview.trim().length > 0) {
        try {
          saveData = (JSON.parse(responseBodyPreview) as SavePkResponse | null) ?? null;
        } catch {
          saveData = null;
        }
      }
      let optimisticWallet =
        typeof saveData?.executorAddress === "string" && saveData.executorAddress.length > 0
          ? { mode: "pk", executorAddress: saveData.executorAddress }
          : null;
      if (!optimisticWallet) {
        const normalizedPk = normalizePrivateKeyInput(pk);
        if (normalizedPk) {
          try {
            const localDerived = privateKeyToAccount(normalizedPk).address;
            optimisticWallet = { mode: "pk", executorAddress: localDerived };
          } catch {}
        }
      }
      if (optimisticWallet) {
        setWallet(optimisticWallet);
        if (optimisticWallet.mode === "pk") {
          writeCachedPkWallet({ mode: "pk", executorAddress: optimisticWallet.executorAddress });
        }
      }
      shouldNotifyBalanceRefresh = true;
      setPkStatus(t("settings.pkSaved"));
      setPk("");
      try {
        const me = await refreshMe();
        if (!me?.wallet && optimisticWallet) {
          setWallet(optimisticWallet);
        }
        if (me?.wallet) {
          try {
            await refreshNativeBalance(me.chainId);
          } catch {
            // Keep wallet saved status even if balance refresh is temporarily unavailable.
          }
        }
      } catch {
        // UI state sync can be retried via the global refresh event.
      }
    } finally {
      if (shouldNotifyBalanceRefresh) {
        notifyNativeBalanceRefresh();
      }
      setBusy(false);
    }
  }

  async function disconnectPk() {
    setPkStatus(null);
    setBusy(true);
    try {
      let res = await apiFetch("/wallet/pk", { method: "DELETE" });
      if (res.status === 401) {
        if (!(await waitUntilMeAuthorized(22_000))) {
          setPkStatus(t("settings.sessionWaitTimeout"));
          return;
        }
        res = await apiFetch("/wallet/pk", { method: "DELETE" });
      }
      if (!res.ok) {
        setPkStatus(await readApiErrorBody(res));
        return;
      }
      writeCachedPkWallet(null);
      setWallet(null);
      await refreshMe();
      notifyNativeBalanceRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function connectWc(chainId: number) {
    setWcStatus(null);
    setBusy(true);
    try {
      const provider = await initWcProvider(chainId);
      const executorAddress = await getWcFirstAccount(provider);
      const sessionJson = await requestWcSessionJson(provider);

      let res = await apiFetch("/wallet/wc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionJson, executorAddress }),
      });
      if (res.status === 401) {
        setWcStatus(t("settings.sessionWait"));
        if (!(await waitUntilMeAuthorized(22_000))) {
          setWcStatus(t("settings.sessionWaitTimeout"));
          return;
        }
        setWcStatus(null);
        res = await apiFetch("/wallet/wc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionJson, executorAddress }),
        });
      }
      if (!res.ok) {
        setWcStatus(await readApiErrorBody(res));
        return;
      }

      setWcStatus(t("settings.walletConnected"));
      writeCachedPkWallet(null);
      const me = await refreshMe();
      if (me?.wallet) {
        try {
          await refreshNativeBalance(me.chainId);
        } catch {
          // Keep wallet saved status even if balance refresh is temporarily unavailable.
        }
      }
      notifyNativeBalanceRefresh();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setWcStatus(msg);
    } finally {
      setBusy(false);
    }
  }

  async function disconnectWc() {
    setWcStatus(null);
    setBusy(true);
    try {
      let res = await apiFetch("/wallet/wc", { method: "DELETE" });
      if (res.status === 401) {
        if (!(await waitUntilMeAuthorized(22_000))) {
          setWcStatus(t("settings.sessionWaitTimeout"));
          return;
        }
        res = await apiFetch("/wallet/wc", { method: "DELETE" });
      }
      if (!res.ok) {
        setWcStatus(await readApiErrorBody(res));
        return;
      }
      writeCachedPkWallet(null);
      await refreshMe();
      notifyNativeBalanceRefresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <h2>{t("settings.title")}</h2>

      <p className="muted">
        <Link to="/billing">{t("settings.billingOpenPage")}</Link>
      </p>

      {(subQ.data?.isActivePaid || subQ.data?.storedTier !== "free") && subQ.data ? (
        <div className="card stack">
          <div className="muted">{t("settings.subscriptionTitle")}</div>
          <p style={{ margin: 0 }}>
            <strong>{t(`subscription.tier.${subQ.data.tier}`)}</strong>
            {subQ.data.expiresAt ? (
              <span className="muted">
                {" "}
                — {t("settings.subscriptionExpires", {
                  date: new Date(subQ.data.expiresAt).toLocaleString(),
                })}
              </span>
            ) : null}
          </p>
          {subQ.data.scheduledChange && subQ.data.renewalTier && subQ.data.expiresAt ? (
            <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
              {t("subscription.scheduledChangeBadge", {
                tier: t(`subscription.tier.${subQ.data.renewalTier}`),
                date: new Date(subQ.data.expiresAt).toLocaleString(),
              })}
            </p>
          ) : null}
          <label style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <input
              type="checkbox"
              checked={subQ.data.autoRenew}
              disabled={autoRenewM.isPending || !subQ.data.isActivePaid}
              onChange={(e) => {
                void (async () => {
                  setSubscriptionStatus(null);
                  try {
                    await autoRenewM.mutateAsync(e.target.checked);
                    setSubscriptionStatus(t("settings.subscriptionAutoRenewSaved"));
                  } catch (err) {
                    setSubscriptionStatus(
                      err instanceof Error ? err.message : t("errors.generic"),
                    );
                  }
                })();
              }}
            />
            <span>{t("settings.subscriptionAutoRenew")}</span>
          </label>
          {subscriptionStatus ? <p className="muted">{subscriptionStatus}</p> : null}
        </div>
      ) : null}

      <div className="card stack">
        <div className="muted">{t("settings.wallet")}</div>
        {meLoading ? (
          <p className="muted">{t("settings.walletLoading")}</p>
        ) : wallet ? (
          <div className="stack">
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
                {wallet.mode}
              </span>
              <MiddleEllipsisCode text={wallet.executorAddress} />
            </div>
            {wallet.mode === "wc" ? (
              <button type="button" disabled={busy} onClick={() => void disconnectWc()}>
                {t("settings.wcDisconnect")}
              </button>
            ) : null}
            {wallet.mode === "pk" && (
              <button type="button" disabled={busy} onClick={() => void disconnectPk()}>
                {t("settings.pkDisconnect")}
              </button>
            )}
          </div>
        ) : (
          <p className="muted">{t("settings.walletNone")}</p>
        )}
        {showWalletSetup ? (
          <p>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void connectWc(uiChainId)}
            >
              {t("settings.wc")}
            </button>
          </p>
        ) : null}
        {wcStatus ? <p className="muted">{wcStatus}</p> : null}
      </div>

      {showWalletSetup ? (
        <>
          <div className="warning-box">
            <strong>{t("settings.pkWarningTitle")}</strong>
            <p style={{ margin: "0.5rem 0" }}>{t("settings.pkWarningBody")}</p>
            <label>
              <input
                type="checkbox"
                checked={pkAccepted}
                onChange={(e) => setPkAccepted(e.target.checked)}
              />
              <span>{t("settings.pkConfirm")}</span>
            </label>
          </div>

          <div className="card stack">
            <label className="stack">
              <span className="muted">{t("settings.pk")}</span>
              <input
                type="password"
                autoComplete="off"
                placeholder="0x…"
                value={pk}
                onChange={(e) => setPk(e.target.value)}
                disabled={!pkAccepted || busy}
              />
            </label>
            <button
              type="button"
              className="primary"
              disabled={!pkAccepted || !pk || busy}
              onClick={() => void submitPk()}
            >
              {t("settings.pkSubmit")}
            </button>
            {pkStatus ? <p className="muted">{pkStatus}</p> : null}
          </div>
        </>
      ) : null}

      {user && (
        <p className="muted">
          {t("settings.telegram")}: {user.first_name} (id {user.id})
        </p>
      )}
    </div>
  );
}
