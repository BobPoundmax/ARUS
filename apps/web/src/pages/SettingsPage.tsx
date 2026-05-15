import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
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
import { formatTopUpUsdInput, formatUsdCreditSettingsUpTo6dp } from "../lib/billingFormat";

type MeWallet = { mode: string; executorAddress: string } | null;
type MeProfile = { uiDefaultChainId?: number } | null;
type MeBilling = { usdCreditBalance: string };
type SavePkResponse = { executorAddress?: string; nativeBalanceRefreshed?: boolean; ok?: boolean };

type BillingCoinOption = { code: string; label: string };
type BillingNetworkOption = { id: string; chainId: number; label: string; coins: BillingCoinOption[] };
type CurrencyOptionsResponse = {
  networks: BillingNetworkOption[];
  defaultNetworkId: string | null;
  defaultPayCurrency: string | null;
  minTopUpUsd?: number;
  maxTopUpUsd?: number;
};

/** Prefer USDC, then USDT, else first coin (NOWPayments `pay_currency` codes). */
function pickDefaultPayCurrency(coins: BillingCoinOption[]): string {
  if (coins.length === 0) return "";
  const lc = (c: BillingCoinOption) => c.code.toLowerCase();
  const usdc = coins.find((c) => lc(c).includes("usdc"));
  if (usdc) return usdc.code;
  const usdt = coins.find((c) => lc(c).includes("usdt"));
  if (usdt) return usdt.code;
  return coins[0]!.code;
}

function normalizePrivateKeyInput(raw: string): `0x${string}` | null {
  const s = raw.trim();
  const hex = s.startsWith("0x") || s.startsWith("0X") ? s.slice(2) : s;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  return `0x${hex.toLowerCase()}` as `0x${string}`;
}

export function SettingsPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const { user, webApp } = useTelegram();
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
  const [billingMinTopUpUsd, setBillingMinTopUpUsd] = useState(1);
  const [resolvedMinTopUpUsd, setResolvedMinTopUpUsd] = useState(1);
  const [billingMaxTopUpUsd, setBillingMaxTopUpUsd] = useState(50_000);
  const [currencyNetworks, setCurrencyNetworks] = useState<BillingNetworkOption[]>([]);
  const [selectedNetworkId, setSelectedNetworkId] = useState("");
  const [selectedPayCurrency, setSelectedPayCurrency] = useState("");
  const [currenciesLoading, setCurrenciesLoading] = useState(false);
  const [currenciesError, setCurrenciesError] = useState<string | null>(null);
  const [topUpBusy, setTopUpBusy] = useState(false);
  const [topUpMessage, setTopUpMessage] = useState<string | null>(null);
  const [lastDeposit, setLastDeposit] = useState<{
    orderId: string;
    payAddress: string;
    payAmount: string;
    payCurrency: string;
    invoiceUrl: string | null;
  } | null>(null);

  /** Prevents an older min-top-up fetch from overwriting state after the user picks another coin/network. */
  const minTopUpRequestGenRef = useRef(0);
  const minTopUpAbortRef = useRef<AbortController | null>(null);
  const billingMinTopUpUsdRef = useRef(1);

  useEffect(() => {
    billingMinTopUpUsdRef.current = billingMinTopUpUsd;
  }, [billingMinTopUpUsd]);

  const fetchMinTopUpForPayCode = useCallback((payRaw: string, envFloorSnapshot?: number) => {
    const pay = payRaw.trim().toLowerCase();
    if (!pay) return;
    minTopUpAbortRef.current?.abort();
    const ac = new AbortController();
    minTopUpAbortRef.current = ac;
    const requestId = ++minTopUpRequestGenRef.current;
    // #region agent log
    void fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1a687c" },
      body: JSON.stringify({
        sessionId: "1a687c",
        location: "SettingsPage.tsx:fetchMinTopUpForPayCode:start",
        message: "min_topup_fetch_start",
        data: { hypothesisId: "H3", pay, requestId },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
    const isStale = () => requestId !== minTopUpRequestGenRef.current || ac.signal.aborted;
    const floorForRequest = () => {
      if (typeof envFloorSnapshot === "number" && Number.isFinite(envFloorSnapshot) && envFloorSnapshot > 0) {
        return envFloorSnapshot;
      }
      return billingMinTopUpUsdRef.current;
    };

    void (async () => {
      const path = `/billing/nowpayments/min-top-up-usd?pay_currency=${encodeURIComponent(pay)}`;
      const applyFloor = () => {
        if (isStale()) return;
        const floor = floorForRequest();
        setResolvedMinTopUpUsd(floor);
        setTopUpAmount(formatTopUpUsdInput(floor));
      };
      try {
        let res = await apiFetch(path, { signal: ac.signal });
        if (res.status === 401) {
          if (!(await waitUntilMeAuthorized(22_000)) || isStale()) return;
          res = await apiFetch(path, { signal: ac.signal });
        }
        if (isStale()) return;
        if (res.status === 503) {
          applyFloor();
          return;
        }
        if (!res.ok) {
          applyFloor();
          return;
        }
        const d = (await res.json()) as { minTopUpUsd?: number };
        if (isStale()) return;
        const floor = floorForRequest();
        const minUsd = Number.isFinite(d.minTopUpUsd ?? NaN) ? (d.minTopUpUsd as number) : floor;
        // #region agent log
        void fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1a687c" },
          body: JSON.stringify({
            sessionId: "1a687c",
            location: "SettingsPage.tsx:fetchMinTopUpForPayCode",
            message: "min_topup_applied_client",
            data: {
              hypothesisId: "H3_H4",
              pay,
              requestId,
              staleGen: minTopUpRequestGenRef.current,
              apiMinTopUpUsd: d.minTopUpUsd,
              floor,
              appliedMinUsd: minUsd,
            },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
        setResolvedMinTopUpUsd(minUsd);
        setTopUpAmount(formatTopUpUsdInput(minUsd));
      } catch {
        if (isStale()) return;
        applyFloor();
      }
    })();
  }, []);

  useEffect(
    () => () => {
      minTopUpAbortRef.current?.abort();
    },
    [],
  );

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

  const loadCurrencies = useCallback(async (refreshList = false) => {
    setCurrenciesLoading(true);
    setCurrenciesError(null);
    try {
      const path = refreshList
        ? "/billing/nowpayments/currency-options?refresh=1"
        : "/billing/nowpayments/currency-options";
      let res = await apiFetch(path);
      if (res.status === 401) {
        if (!(await waitUntilMeAuthorized(22_000))) {
          setCurrenciesError(t("settings.sessionWaitTimeout"));
          return;
        }
        res = await apiFetch(path);
      }
      if (res.status === 503) {
        setCurrencyNetworks([]);
        setSelectedNetworkId("");
        setSelectedPayCurrency("");
        return;
      }
      if (!res.ok) {
        setCurrenciesError(await readApiErrorBody(res));
        setCurrencyNetworks([]);
        return;
      }
      const data = (await res.json()) as CurrencyOptionsResponse;
      setCurrencyNetworks(data.networks);
      const floor = Number.isFinite(data.minTopUpUsd ?? NaN) ? (data.minTopUpUsd as number) : 1;
      setBillingMinTopUpUsd(floor);
      setResolvedMinTopUpUsd(floor);
      setBillingMaxTopUpUsd(Number.isFinite(data.maxTopUpUsd ?? NaN) ? (data.maxTopUpUsd as number) : 50_000);

      const preferredNet = data.networks.find((n) => n.id === String(uiChainId) && n.coins.length > 0);
      let netId: string;
      let pay: string;

      if (preferredNet) {
        netId = preferredNet.id;
        const defLc = data.defaultPayCurrency?.trim().toLowerCase() ?? "";
        const onPreferred =
          defLc && preferredNet.coins.some((c) => c.code.toLowerCase() === defLc)
            ? preferredNet.coins.find((c) => c.code.toLowerCase() === defLc)!.code
            : "";
        pay = onPreferred || pickDefaultPayCurrency(preferredNet.coins);
      } else {
        netId = data.defaultNetworkId ?? data.networks[0]?.id ?? "";
        const netForId = data.networks.find((n) => n.id === netId);
        const defLc = data.defaultPayCurrency?.trim().toLowerCase() ?? "";
        const onNet =
          defLc && netForId?.coins.some((c) => c.code.toLowerCase() === defLc)
            ? netForId.coins.find((c) => c.code.toLowerCase() === defLc)!.code
            : "";
        pay = onNet || (netForId ? pickDefaultPayCurrency(netForId.coins) : "");
      }

      setSelectedNetworkId(netId);
      setSelectedPayCurrency(pay);
      if (pay) fetchMinTopUpForPayCode(pay, floor);
    } catch (e) {
      setCurrenciesError(e instanceof Error ? e.message : String(e));
      setCurrencyNetworks([]);
    } finally {
      setCurrenciesLoading(false);
    }
  }, [t, fetchMinTopUpForPayCode, uiChainId]);

  const billingSettingsLoadKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (meLoading) return;
    if (location.pathname !== "/settings") return;
    const navKey = `${location.pathname}:${location.key}`;
    if (billingSettingsLoadKeyRef.current === navKey) return;
    billingSettingsLoadKeyRef.current = navKey;
    void loadCurrencies(true);
  }, [meLoading, location.pathname, location.key, loadCurrencies]);

  useEffect(() => {
    if (currencyNetworks.length === 0) return;
    if (!selectedNetworkId || !currencyNetworks.some((n) => n.id === selectedNetworkId)) {
      const first = currencyNetworks[0]!;
      const nextPay = pickDefaultPayCurrency(first.coins);
      setSelectedNetworkId(first.id);
      setSelectedPayCurrency(nextPay);
      if (nextPay) fetchMinTopUpForPayCode(nextPay, billingMinTopUpUsd);
      return;
    }
    const net = currencyNetworks.find((n) => n.id === selectedNetworkId);
    if (!net || net.coins.length === 0) return;
    if (!selectedPayCurrency || !net.coins.some((c) => c.code === selectedPayCurrency)) {
      const next = pickDefaultPayCurrency(net.coins);
      setSelectedPayCurrency(next);
      fetchMinTopUpForPayCode(next, billingMinTopUpUsd);
    }
  }, [currencyNetworks, selectedNetworkId, selectedPayCurrency, billingMinTopUpUsd, fetchMinTopUpForPayCode]);

  useEffect(() => {
    if (location.hash !== "#account-credits") return;
    const el = document.getElementById("account-credits");
    if (!el) return;
    queueMicrotask(() => el.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, [location.hash]);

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
      if (priceAmountUsd < resolvedMinTopUpUsd || priceAmountUsd > billingMaxTopUpUsd) {
        setTopUpMessage(
          t("settings.billingAmountOutOfRange", { min: resolvedMinTopUpUsd, max: billingMaxTopUpUsd }),
        );
        return;
      }
      const payCur = selectedPayCurrency.trim().toLowerCase();
      if (!payCur) {
        setTopUpMessage(t("settings.billingPickCoin"));
        return;
      }
      const body = { priceAmountUsd, payCurrency: payCur };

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
        const err = await readApiErrorBody(res);
        if (err.includes("invalid_pay_currency")) {
          setTopUpMessage(t("settings.billingInvalidPayCurrency"));
          void loadCurrencies(true);
        } else {
          setTopUpMessage(err);
        }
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

  function openInvoicePaymentUrl(url: string) {
    if (webApp?.openLink) webApp.openLink(url, { try_instant_view: false });
    else window.open(url, "_blank", "noopener,noreferrer");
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
      notifyNativeBalanceRefresh();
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

      <div className="card stack" id="account-credits">
        <div className="muted">{t("settings.billingTitle")}</div>
        {meLoading ? (
          <p className="muted">{t("settings.walletLoading")}</p>
        ) : (
          <>
            <p>
              <strong>{t("settings.billingBalance")}</strong>{" "}
              {usdCreditBalance !== null ? (
                <span>{formatUsdCreditSettingsUpTo6dp(usdCreditBalance)} USD</span>
              ) : (
                <span className="muted">—</span>
              )}
            </p>
            {currenciesLoading ? <p className="muted">{t("settings.billingCurrenciesLoading")}</p> : null}
            {currenciesError ? <p className="muted">{currenciesError}</p> : null}
            {!currenciesLoading && currencyNetworks.length === 0 && !currenciesError ? (
              <p className="muted">{t("settings.billingCurrenciesUnavailable")}</p>
            ) : null}
            <label className="stack">
              <span className="muted">{t("settings.billingNetwork")}</span>
              <select
                value={selectedNetworkId}
                disabled={topUpBusy || currenciesLoading || currencyNetworks.length === 0}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedNetworkId(id);
                  const net = currencyNetworks.find((n) => n.id === id);
                  const nextPay = net ? pickDefaultPayCurrency(net.coins) : "";
                  setSelectedPayCurrency(nextPay);
                  if (nextPay) fetchMinTopUpForPayCode(nextPay, billingMinTopUpUsd);
                }}
              >
                {currencyNetworks.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="stack">
              <span className="muted">{t("settings.billingCoin")}</span>
              <select
                value={selectedPayCurrency}
                disabled={topUpBusy || currenciesLoading || !selectedNetworkId}
                onChange={(e) => {
                  const v = e.target.value;
                  setSelectedPayCurrency(v);
                  fetchMinTopUpForPayCode(v, billingMinTopUpUsd);
                }}
              >
                {(currencyNetworks.find((n) => n.id === selectedNetworkId)?.coins ?? []).map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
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
                  <p>
                    <button type="button" className="primary" onClick={() => openInvoicePaymentUrl(lastDeposit.invoiceUrl!)}>
                      {t("settings.billingPayInBrowser")}
                    </button>
                    <a
                      href={lastDeposit.invoiceUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{ marginLeft: "0.75rem" }}
                    >
                      {t("settings.billingOpenInvoice")}
                    </a>
                  </p>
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
