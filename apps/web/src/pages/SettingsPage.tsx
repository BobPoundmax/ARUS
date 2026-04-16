import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { privateKeyToAccount } from "viem/accounts";
import { useTelegram } from "../hooks/useTelegram";
import {
  apiFetch,
  notifyNativeBalanceRefresh,
  readApiErrorBody,
  refreshNativeBalance,
} from "../lib/api";
import { readCachedPkWallet, writeCachedPkWallet } from "../lib/walletCache";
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
      if (!res.ok) {
        const cachedWallet = readCachedPkWallet();
        // #region agent log
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
          body: JSON.stringify({
            sessionId: "81007e",
            runId: "post-fix",
            hypothesisId: "H11",
            location: "apps/web/src/pages/SettingsPage.tsx:refreshMe:fallback",
            message: "Used cached PK wallet fallback after /me failure",
            data: {
              status: res.status,
              hasCachedWallet: Boolean(cachedWallet),
            },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
        setWallet(cachedWallet);
        setUiChainId(8453);
        return { wallet: (cachedWallet ?? null) as MeWallet, chainId: 8453 };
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

  async function submitPk() {
    setPkStatus(null);
    setBusy(true);
    let shouldNotifyBalanceRefresh = false;
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
      body: JSON.stringify({
        sessionId: "81007e",
        runId: "pk-connect-debug-pre-fix",
        hypothesisId: "H4",
        location: "apps/web/src/pages/SettingsPage.tsx:submitPk:start",
        message: "Started private key save flow",
        data: {
          pkLength: pk.trim().length,
          pkAccepted,
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
    try {
      const res = await apiFetch("/wallet/pk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ privateKey: pk }),
      });
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
        body: JSON.stringify({
          sessionId: "81007e",
          runId: "pk-connect-debug-pre-fix",
          hypothesisId: "H4",
          location: "apps/web/src/pages/SettingsPage.tsx:submitPk:response",
          message: "Received /wallet/pk response",
          data: {
            ok: res.ok,
            status: res.status,
          },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      if (!res.ok) {
        setPkStatus(await readApiErrorBody(res));
        return;
      }
      const responseBodyPreview = await res.text();
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
        body: JSON.stringify({
          sessionId: "81007e",
          runId: "pk-connect-debug-pre-fix",
          hypothesisId: "H8",
          location: "apps/web/src/pages/SettingsPage.tsx:submitPk:responseBody",
          message: "Captured /wallet/pk response metadata before JSON parse",
          data: {
            contentType: res.headers.get("content-type"),
            bodyPreview: responseBodyPreview.slice(0, 160),
          },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      let saveData: SavePkResponse | null = null;
      if (responseBodyPreview.trim().length > 0) {
        try {
          saveData = (JSON.parse(responseBodyPreview) as SavePkResponse | null) ?? null;
        } catch (e) {
          // #region agent log
          fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
            body: JSON.stringify({
              sessionId: "81007e",
              runId: "pk-connect-debug-pre-fix",
              hypothesisId: "H9",
              location: "apps/web/src/pages/SettingsPage.tsx:submitPk:jsonParseError",
              message: "Failed to parse /wallet/pk response JSON",
              data: {
                parseError: e instanceof Error ? e.message : String(e),
                contentType: res.headers.get("content-type"),
              },
              timestamp: Date.now(),
            }),
          }).catch(() => {});
          // #endregion
        }
      } else {
        // #region agent log
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
          body: JSON.stringify({
            sessionId: "81007e",
            runId: "pk-connect-debug-pre-fix",
            hypothesisId: "H8",
            location: "apps/web/src/pages/SettingsPage.tsx:submitPk:emptyBody",
            message: "Received empty /wallet/pk response body",
            data: {
              contentType: res.headers.get("content-type"),
              bodyLength: responseBodyPreview.length,
            },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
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
            // #region agent log
            fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
              body: JSON.stringify({
                sessionId: "81007e",
                runId: "post-fix",
                hypothesisId: "H10",
                location: "apps/web/src/pages/SettingsPage.tsx:submitPk:localDerive",
                message: "Derived executor address locally from PK as fallback",
                data: {
                  derivedAddressPrefix: localDerived.slice(0, 8),
                },
                timestamp: Date.now(),
              }),
            }).catch(() => {});
            // #endregion
          } catch {
            // #region agent log
            fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
              body: JSON.stringify({
                sessionId: "81007e",
                runId: "post-fix",
                hypothesisId: "H10",
                location: "apps/web/src/pages/SettingsPage.tsx:submitPk:localDeriveError",
                message: "Failed to derive executor address locally from PK",
                data: {
                  normalizedPkLength: normalizedPk.length,
                },
                timestamp: Date.now(),
              }),
            }).catch(() => {});
            // #endregion
          }
        }
      }
      if (optimisticWallet) {
        setWallet(optimisticWallet);
        if (optimisticWallet.mode === "pk") {
          writeCachedPkWallet({ mode: "pk", executorAddress: optimisticWallet.executorAddress });
          // #region agent log
          fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
            body: JSON.stringify({
              sessionId: "81007e",
              runId: "post-fix",
              hypothesisId: "H11",
              location: "apps/web/src/pages/SettingsPage.tsx:submitPk:cacheWrite",
              message: "Persisted PK wallet cache after save",
              data: {
                addressPrefix: optimisticWallet.executorAddress.slice(0, 8),
              },
              timestamp: Date.now(),
            }),
          }).catch(() => {});
          // #endregion
        }
      }
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
        body: JSON.stringify({
          sessionId: "81007e",
          runId: "post-fix",
          hypothesisId: "H7",
          location: "apps/web/src/pages/SettingsPage.tsx:submitPk:optimisticWallet",
          message: "Applied optimistic PK wallet state from save response",
          data: {
            hasExecutorAddressInResponse: Boolean(optimisticWallet?.executorAddress),
          },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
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
        // #region agent log
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "81007e" },
          body: JSON.stringify({
            sessionId: "81007e",
            runId: "pk-connect-debug-pre-fix",
            hypothesisId: "H5",
            location: "apps/web/src/pages/SettingsPage.tsx:submitPk:notify",
            message: "Dispatched native balance refresh event after PK save",
            data: {
              notified: true,
            },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
      }
      setBusy(false);
    }
  }

  async function disconnectPk() {
    setPkStatus(null);
    setBusy(true);
    try {
      const res = await apiFetch("/wallet/pk", { method: "DELETE" });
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

      const res = await apiFetch("/wallet/wc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionJson, executorAddress }),
      });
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
      const res = await apiFetch("/wallet/wc", { method: "DELETE" });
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
            <div>
              <span className="muted">{t("settings.walletMode")}: </span>
              <strong>{wallet.mode}</strong>
            </div>
            <div>
              <span className="muted">{t("settings.walletAddress")}: </span>
              <code style={{ wordBreak: "break-all" }}>{wallet.executorAddress}</code>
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
        {!wallet ? (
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
        ) : wallet.mode !== "wc" ? (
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

      {wallet?.mode !== "pk" ? (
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
            {pkStatus && <p className="muted">{pkStatus}</p>}
          </div>
        </>
      ) : pkStatus ? (
        <p className="muted">{pkStatus}</p>
      ) : null}

      {user && (
        <p className="muted">
          {t("settings.telegram")}: {user.first_name} (id {user.id})
        </p>
      )}
    </div>
  );
}
