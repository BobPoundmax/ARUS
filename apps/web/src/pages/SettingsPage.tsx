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
type MeBilling = { usdCreditBalance: string };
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
  const [usdCreditBalance, setUsdCreditBalance] = useState<string | null>(null);
  const [topUpAmount, setTopUpAmount] = useState("10");
  const [topUpPayCurrency, setTopUpPayCurrency] = useState("");
  const [topUpBusy, setTopUpBusy] = useState(false);
  const [topUpMessage, setTopUpMessage] = useState<string | null>(null);
  const [lastDeposit, setLastDeposit] = useState<{
    orderId: string;
    payAddress: string;
    payAmount: string;
    payCurrency: string;
    invoiceUrl: string | null;
  } | null>(null);

  const refreshMe = useCallback(async () => {
    setMeLoading(true);
    try {
      const res = await apiFetch("/me");
      if (!res.ok) {
        writeCachedPkWallet(null);
        setWallet(null);
        setUsdCreditBalance(null);
        setUiChainId(8453);
        return { wallet: null, chainId: 8453 };
      }
      const data = (await res.json()) as { wallet: MeWallet; profile: MeProfile; billing?: MeBilling };
      setWallet(data.wallet);
      setUsdCreditBalance(data.billing?.usdCreditBalance ?? null);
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

  async function createDepositIntent() {
    setTopUpMessage(null);
    setTopUpBusy(true);
    try {
      const priceAmountUsd = Number(topUpAmount);
      if (!Number.isFinite(priceAmountUsd) || priceAmountUsd <= 0) {
        setTopUpMessage(t("settings.billingInvalidAmount"));
        return;
      }
      const body: { priceAmountUsd: number; payCurrency?: string } = { priceAmountUsd };
      const pc = topUpPayCurrency.trim().toLowerCase();
      if (pc.length > 0) body.payCurrency = pc;

      let res = await apiFetch("/billing/deposit-intents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        if (!(await waitUntilMeAuthorized(22_000))) {
          setTopUpMessage(t("settings.sessionWaitTimeout"));
          return;
        }
        res = await apiFetch("/billing/deposit-intents", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      }
      if (res.status === 503) {
        setTopUpMessage(t("settings.billingNotConfigured"));
        return;
      }
      if (!res.ok) {
        setTopUpMessage(await readApiErrorBody(res));
        return;
      }
      const d = (await res.json()) as {
        orderId: string;
        payAddress: string;
        payAmount: string;
        payCurrency: string;
        invoiceUrl: string | null;
      };
      setLastDeposit({
        orderId: d.orderId,
        payAddress: d.payAddress,
        payAmount: d.payAmount,
        payCurrency: d.payCurrency,
        invoiceUrl: d.invoiceUrl,
      });
      setTopUpMessage(t("settings.billingInvoiceCreated"));
    } finally {
      setTopUpBusy(false);
    }
  }

  async function refreshDepositStatus() {
    if (!lastDeposit?.orderId) return;
    setTopUpBusy(true);
    setTopUpMessage(null);
    try {
      const res = await apiFetch(`/billing/deposit-intents/${lastDeposit.orderId}`);
      if (!res.ok) {
        setTopUpMessage(await readApiErrorBody(res));
        return;
      }
      const d = (await res.json()) as { status: string };
      setTopUpMessage(t("settings.billingStatus", { status: d.status }));
      await refreshMe();
    } finally {
      setTopUpBusy(false);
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

      <div className="card stack">
        <div className="muted">{t("settings.billingTitle")}</div>
        {meLoading ? (
          <p className="muted">{t("settings.walletLoading")}</p>
        ) : (
          <>
            <p>
              <strong>{t("settings.billingBalance")}</strong>{" "}
              {usdCreditBalance !== null ? (
                <span>{usdCreditBalance} USD</span>
              ) : (
                <span className="muted">—</span>
              )}
            </p>
            <label className="stack">
              <span className="muted">{t("settings.billingAmountUsd")}</span>
              <input
                type="text"
                inputMode="decimal"
                value={topUpAmount}
                onChange={(e) => setTopUpAmount(e.target.value)}
                disabled={topUpBusy}
              />
            </label>
            <label className="stack">
              <span className="muted">{t("settings.billingPayCurrencyOptional")}</span>
              <input
                type="text"
                placeholder="usdtbsc"
                value={topUpPayCurrency}
                onChange={(e) => setTopUpPayCurrency(e.target.value)}
                disabled={topUpBusy}
              />
            </label>
            <p>
              <button type="button" className="primary" disabled={topUpBusy} onClick={() => void createDepositIntent()}>
                {t("settings.billingCreateInvoice")}
              </button>
              {lastDeposit ? (
                <button
                  type="button"
                  style={{ marginLeft: "0.5rem" }}
                  disabled={topUpBusy}
                  onClick={() => void refreshDepositStatus()}
                >
                  {t("settings.billingRefreshStatus")}
                </button>
              ) : null}
            </p>
            {topUpMessage ? <p className="muted">{topUpMessage}</p> : null}
            {lastDeposit ? (
              <div className="stack" style={{ marginTop: "0.5rem" }}>
                <div className="muted">{t("settings.billingPayTo")}</div>
                <MiddleEllipsisCode text={lastDeposit.payAddress} />
                <p className="muted">
                  {t("settings.billingPayAmount")}: {lastDeposit.payAmount} {lastDeposit.payCurrency}
                </p>
                {lastDeposit.invoiceUrl ? (
                  <a href={lastDeposit.invoiceUrl} target="_blank" rel="noreferrer">
                    {t("settings.billingOpenInvoice")}
                  </a>
                ) : null}
              </div>
            ) : null}
          </>
        )}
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
