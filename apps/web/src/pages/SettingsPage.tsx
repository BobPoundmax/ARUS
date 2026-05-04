import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { privateKeyToAccount } from "viem/accounts";
import { useTelegram } from "../hooks/useTelegram";
import {
  apiFetch,
  ME_SYNCED_EVENT,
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
  const { user } = useTelegram();
  const [pk, setPk] = useState("");
  const [pkAccepted, setPkAccepted] = useState(false);
  const [pkStatus, setPkStatus] = useState<string | null>(null);
  const [wallet, setWallet] = useState<MeWallet>(null);
  const [meLoading, setMeLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [wcStatus, setWcStatus] = useState<string | null>(null);
  const [uiChainId, setUiChainId] = useState(8453);

  const refreshMe = useCallback(async () => {
    setMeLoading(true);
    try {
      const res = await apiFetch("/me");
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "3edf85" },
        body: JSON.stringify({
          sessionId: "3edf85",
          runId: "pre-fix",
          hypothesisId: "H6",
          location: "apps/web/src/pages/SettingsPage.tsx:42",
          message: "settings refreshMe /me response",
          data: {
            ok: res.ok,
            status: res.status,
          },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      if (!res.ok) {
        writeCachedPkWallet(null);
        setWallet(null);
        setUiChainId(8453);
        // #region agent log
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "3edf85" },
          body: JSON.stringify({
            sessionId: "3edf85",
            runId: "pre-fix",
            hypothesisId: "H6",
            location: "apps/web/src/pages/SettingsPage.tsx:45",
            message: "settings refreshMe /me not ok — cleared cache",
            data: { status: res.status },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
        return { wallet: null, chainId: 8453 };
      }
      const data = (await res.json()) as { wallet: MeWallet; profile: MeProfile };
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "3edf85" },
        body: JSON.stringify({
          sessionId: "3edf85",
          runId: "pre-fix",
          hypothesisId: "H6",
          location: "apps/web/src/pages/SettingsPage.tsx:52",
          message: "settings refreshMe parsed payload",
          data: {
            hasWallet: Boolean(data.wallet),
            walletMode: data.wallet?.mode ?? null,
            hasExecutorAddress: Boolean(data.wallet?.executorAddress),
            uiDefaultChainId: data.profile?.uiDefaultChainId ?? null,
          },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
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
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "3edf85" },
        body: JSON.stringify({
          sessionId: "3edf85",
          runId: "pre-fix",
          hypothesisId: "H7",
          location: "apps/web/src/pages/SettingsPage.tsx:75",
          message: "settings session-ready event observed",
          data: {},
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      void refreshMe();
    };
    window.addEventListener(SESSION_READY_EVENT, handler);
    return () => window.removeEventListener(SESSION_READY_EVENT, handler);
  }, [refreshMe]);

  useEffect(() => {
    const handler = () => {
      void refreshMe();
    };
    window.addEventListener(ME_SYNCED_EVENT, handler);
    return () => window.removeEventListener(ME_SYNCED_EVENT, handler);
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
        // #region agent log
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "3edf85" },
          body: JSON.stringify({
            sessionId: "3edf85",
            runId: "pre-fix",
            hypothesisId: "H9",
            location: "apps/web/src/pages/SettingsPage.tsx:submitPk",
            message: "wallet/pk 401 — wait for Telegram session",
            data: {},
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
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
