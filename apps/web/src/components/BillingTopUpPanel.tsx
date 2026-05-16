import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { useTelegram } from "../hooks/useTelegram";
import {
  useBillingCurrencyOptions,
  useBillingMinTopUpUsd,
  refreshBillingCurrencyOptions,
} from "../hooks/useBillingQueries";
import {
  apiFetch,
  notifyMeSynced,
  notifyNativeBalanceRefresh,
  readApiErrorBody,
  waitUntilMeAuthorized,
} from "../lib/api";
import { formatTopUpUsdInput } from "../lib/billingFormat";
import { copyToClipboard } from "../lib/copyToClipboard";
import {
  pickDefaultPayCurrency,
  resolveInitialBillingSelection,
  type BillingNetworkOption,
} from "../lib/billingUtils";
import { MiddleEllipsisCode } from "./MiddleEllipsisCode";

type Props = {
  uiChainId: number;
  meLoading: boolean;
  onBalanceUpdated?: () => void | Promise<void>;
};

export function BillingTopUpPanel({ uiChainId, meLoading, onBalanceUpdated }: Props) {
  const { t } = useTranslation();
  const { webApp } = useTelegram();
  const queryClient = useQueryClient();

  const {
    data: currencyData,
    isLoading: currenciesLoading,
    error: currenciesQueryError,
    isError: currenciesIsError,
  } = useBillingCurrencyOptions(!meLoading);

  const [selectedNetworkId, setSelectedNetworkId] = useState("");
  const [selectedPayCurrency, setSelectedPayCurrency] = useState("");
  const [topUpAmount, setTopUpAmount] = useState("10");
  const [topUpBusy, setTopUpBusy] = useState(false);
  const [topUpMessage, setTopUpMessage] = useState<string | null>(null);
  const [refreshingOptions, setRefreshingOptions] = useState(false);
  const [lastDeposit, setLastDeposit] = useState<{
    orderId: string;
    payAddress: string;
    payAmount: string;
    payCurrency: string;
    invoiceUrl: string | null;
  } | null>(null);

  const selectionInitializedRef = useRef(false);
  const userPickedNetworkRef = useRef(false);
  const userEditedAmountRef = useRef(false);
  const lastSyncedUiChainIdRef = useRef<number | null>(null);

  const currencyNetworks = currencyData?.networks ?? [];
  const hasAnyPayCurrency = currencyNetworks.some((n) => n.coins.length > 0);
  const selectedNet = currencyNetworks.find((n) => n.id === selectedNetworkId);
  const selectedNetCoins = selectedNet?.coins ?? [];
  const billingMinTopUpUsd = Number.isFinite(currencyData?.minTopUpUsd ?? NaN)
    ? (currencyData!.minTopUpUsd as number)
    : 1;
  const billingMaxTopUpUsd = Number.isFinite(currencyData?.maxTopUpUsd ?? NaN)
    ? (currencyData!.maxTopUpUsd as number)
    : 50_000;

  const payForMinQuery = selectedPayCurrency.trim().toLowerCase();
  const { data: minTopUpFromApi, isFetching: minTopUpFetching } = useBillingMinTopUpUsd(
    payForMinQuery,
    !meLoading && payForMinQuery.length > 0,
  );

  const resolvedMinTopUpUsd =
    minTopUpFromApi !== null && minTopUpFromApi !== undefined
      ? minTopUpFromApi
      : billingMinTopUpUsd;

  useEffect(() => {
    if (!currencyData || currencyData.networks.length === 0) return;
    if (selectionInitializedRef.current) return;
    selectionInitializedRef.current = true;
    const { networkId, payCurrency } = resolveInitialBillingSelection(currencyData, uiChainId);
    setSelectedNetworkId(networkId);
    setSelectedPayCurrency(payCurrency);
    lastSyncedUiChainIdRef.current = uiChainId;
  }, [currencyData, uiChainId]);

  useEffect(() => {
    if (!currencyData || currencyNetworks.length === 0) return;
    if (!selectedNetworkId) return;

    const networkValid = currencyNetworks.some((n) => n.id === selectedNetworkId);
    if (!networkValid) {
      const { networkId, payCurrency } = resolveInitialBillingSelection(currencyData, uiChainId);
      setSelectedNetworkId(networkId);
      setSelectedPayCurrency(payCurrency);
      return;
    }
    const net = currencyNetworks.find((n) => n.id === selectedNetworkId);
    if (!net) return;
    if (net.coins.length === 0) {
      if (selectedPayCurrency) setSelectedPayCurrency("");
      return;
    }
    if (!selectedPayCurrency || !net.coins.some((c) => c.code === selectedPayCurrency)) {
      setSelectedPayCurrency(pickDefaultPayCurrency(net.coins));
    }
  }, [currencyData, currencyNetworks, selectedNetworkId, selectedPayCurrency, uiChainId]);

  useEffect(() => {
    if (!currencyData || currencyNetworks.length === 0) return;
    if (!selectionInitializedRef.current) return;
    if (userPickedNetworkRef.current) return;
    if (lastSyncedUiChainIdRef.current === uiChainId) return;

    const hasPreferred = currencyData.networks.some(
      (n) => n.id === String(uiChainId) && n.coins.length > 0,
    );
    if (!hasPreferred) {
      lastSyncedUiChainIdRef.current = uiChainId;
      return;
    }

    const { networkId, payCurrency } = resolveInitialBillingSelection(currencyData, uiChainId);
    setSelectedNetworkId(networkId);
    setSelectedPayCurrency(payCurrency);
    userEditedAmountRef.current = false;
    lastSyncedUiChainIdRef.current = uiChainId;
  }, [currencyData, currencyNetworks, uiChainId]);

  useEffect(() => {
    if (userEditedAmountRef.current || minTopUpFetching) return;
    if (!payForMinQuery) return;
    setTopUpAmount(formatTopUpUsdInput(resolvedMinTopUpUsd));
  }, [resolvedMinTopUpUsd, payForMinQuery, minTopUpFetching]);

  const currenciesError =
    currenciesIsError && currenciesQueryError
      ? currenciesQueryError instanceof Error
        ? currenciesQueryError.message === "session_wait_timeout"
          ? t("settings.sessionWaitTimeout")
          : currenciesQueryError.message
        : String(currenciesQueryError)
      : null;

  const handleRefreshOptions = useCallback(async () => {
    setRefreshingOptions(true);
    setTopUpMessage(null);
    try {
      const data = await refreshBillingCurrencyOptions(queryClient);
      selectionInitializedRef.current = false;
      userPickedNetworkRef.current = false;
      if (data.networks.length > 0) {
        const { networkId, payCurrency } = resolveInitialBillingSelection(data, uiChainId);
        setSelectedNetworkId(networkId);
        setSelectedPayCurrency(payCurrency);
        userEditedAmountRef.current = false;
        lastSyncedUiChainIdRef.current = uiChainId;
        selectionInitializedRef.current = true;
      }
    } catch (e) {
      setTopUpMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setRefreshingOptions(false);
    }
  }, [queryClient, uiChainId]);

  async function createDepositIntent() {
    setTopUpMessage(null);
    setTopUpBusy(true);
    try {
      const priceAmountUsd = Number(topUpAmount);
      if (!Number.isFinite(priceAmountUsd) || priceAmountUsd <= 0) {
        setTopUpMessage(t("billing.invalidAmount"));
        return;
      }
      if (priceAmountUsd < resolvedMinTopUpUsd || priceAmountUsd > billingMaxTopUpUsd) {
        setTopUpMessage(
          t("billing.amountOutOfRange", { min: resolvedMinTopUpUsd, max: billingMaxTopUpUsd }),
        );
        return;
      }
      const netForPay = currencyNetworks.find((n) => n.id === selectedNetworkId);
      if (!netForPay?.coins.length) {
        setTopUpMessage(t("billing.pickCoin"));
        return;
      }
      const payCur = selectedPayCurrency.trim().toLowerCase();
      if (!payCur) {
        setTopUpMessage(t("billing.pickCoin"));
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
        setTopUpMessage(t("billing.notConfigured"));
        return;
      }
      if (!res.ok) {
        const err = await readApiErrorBody(res);
        if (err.includes("invalid_pay_currency")) {
          setTopUpMessage(t("billing.invalidPayCurrency"));
          void handleRefreshOptions();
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
      setTopUpMessage(t("billing.invoiceCreated"));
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
      setTopUpMessage(t("billing.status", { status: d.status }));
      await onBalanceUpdated?.();
      notifyMeSynced();
      notifyNativeBalanceRefresh();
    } finally {
      setTopUpBusy(false);
    }
  }

  const panelBusy = topUpBusy || refreshingOptions;

  if (meLoading) {
    return <p className="muted">{t("settings.walletLoading")}</p>;
  }

  return (
    <>
      {currenciesLoading ? <p className="muted">{t("billing.currenciesLoading")}</p> : null}
      {currenciesError ? <p className="muted">{currenciesError}</p> : null}
      {!currenciesLoading && !currenciesError && (currencyNetworks.length === 0 || !hasAnyPayCurrency) ? (
        <p className="muted">{t("billing.currenciesUnavailable")}</p>
      ) : null}
      <label className="stack">
        <span className="muted">{t("billing.network")}</span>
        <select
          value={selectedNetworkId}
          disabled={panelBusy || currenciesLoading || currencyNetworks.length === 0}
          onChange={(e) => {
            const id = e.target.value;
            userPickedNetworkRef.current = true;
            setSelectedNetworkId(id);
            const net = currencyNetworks.find((n: BillingNetworkOption) => n.id === id);
            const nextPay = net ? pickDefaultPayCurrency(net.coins) : "";
            setSelectedPayCurrency(nextPay);
            userEditedAmountRef.current = false;
          }}
        >
          {currencyNetworks.map((n) => (
            <option key={n.id} value={n.id}>
              {n.coins.length === 0 ? `${n.label} ${t("billing.networkNoPaySuffix")}` : n.label}
            </option>
          ))}
        </select>
      </label>
      <label className="stack">
        <span className="muted">{t("billing.coin")}</span>
        <select
          value={selectedPayCurrency}
          disabled={
            panelBusy || currenciesLoading || !selectedNetworkId || selectedNetCoins.length === 0
          }
          onChange={(e) => {
            setSelectedPayCurrency(e.target.value);
            userEditedAmountRef.current = false;
          }}
        >
          {selectedNetCoins.length === 0 ? (
            <option value="">{t("billing.coinPlaceholderNoPay")}</option>
          ) : (
            selectedNetCoins.map((c) => (
              <option key={c.code} value={c.code}>
                {c.label}
              </option>
            ))
          )}
        </select>
      </label>
      <label className="stack">
        <span className="muted">{t("billing.amountUsd")}</span>
        <input
          type="text"
          inputMode="decimal"
          value={topUpAmount}
          onChange={(e) => {
            userEditedAmountRef.current = true;
            setTopUpAmount(e.target.value);
          }}
          disabled={panelBusy}
        />
      </label>
      <p>
        <button
          type="button"
          className="primary"
          disabled={
            panelBusy ||
            !hasAnyPayCurrency ||
            !selectedPayCurrency.trim() ||
            selectedNetCoins.length === 0
          }
          onClick={() => void createDepositIntent()}
        >
          {t("billing.createInvoice")}
        </button>
        {lastDeposit ? (
          <button
            type="button"
            style={{ marginLeft: "0.5rem" }}
            disabled={panelBusy}
            onClick={() => void refreshDepositStatus()}
          >
            {t("billing.refreshStatus")}
          </button>
        ) : null}
      </p>
      {topUpMessage ? <p className="muted">{topUpMessage}</p> : null}
      {lastDeposit ? (
        <DepositDetails
          lastDeposit={lastDeposit}
          openInvoicePaymentUrl={openInvoicePaymentUrl}
          webApp={webApp}
          t={t}
        />
      ) : null}
    </>
  );
}

type WebAppBridge = ReturnType<typeof useTelegram>["webApp"];

function tgHapticLight(webApp: WebAppBridge) {
  const w = webApp as { HapticFeedback?: { impactOccurred?: (style: string) => void } } | undefined;
  w?.HapticFeedback?.impactOccurred?.("light");
}

function DepositDetails({
  lastDeposit,
  openInvoicePaymentUrl,
  webApp,
  t,
}: {
  lastDeposit: {
    payAddress: string;
    payAmount: string;
    payCurrency: string;
    invoiceUrl: string | null;
  };
  openInvoicePaymentUrl: (url: string) => void;
  webApp: WebAppBridge;
  t: (key: string) => string;
}) {
  const [copyFeedback, setCopyFeedback] = useState<"success" | "error" | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  function scheduleFeedback(next: "success" | "error") {
    if (feedbackTimerRef.current !== null) clearTimeout(feedbackTimerRef.current);
    setCopyFeedback(next);
    feedbackTimerRef.current = setTimeout(() => {
      setCopyFeedback(null);
      feedbackTimerRef.current = null;
    }, 2000);
  }

  async function handleCopy(text: string) {
    const ok = await copyToClipboard(text);
    if (ok) tgHapticLight(webApp);
    scheduleFeedback(ok ? "success" : "error");
  }

  const tgLinkColor = webApp?.themeParams?.link_color;
  const copyLinkStyle: CSSProperties = tgLinkColor ? { color: tgLinkColor } : {};

  return (
    <div className="stack" style={{ marginTop: "0.5rem" }}>
      <div className="muted">{t("billing.payTo")}</div>
      <a
        href="#"
        className="billing-copy-value"
        title={t("billing.copyHint")}
        style={copyLinkStyle}
        onClick={(e) => {
          e.preventDefault();
          void handleCopy(lastDeposit.payAddress);
        }}
      >
        <MiddleEllipsisCode text={lastDeposit.payAddress} />
      </a>
      <a
        href="#"
        className="billing-copy-value billing-copy-value_amount"
        title={t("billing.copyHint")}
        style={copyLinkStyle}
        onClick={(e) => {
          e.preventDefault();
          void handleCopy(lastDeposit.payAmount);
        }}
      >
        <span className="muted">{t("billing.payAmount")}:</span>{" "}
        {lastDeposit.payAmount} {lastDeposit.payCurrency}
      </a>
      {copyFeedback === "success" ? (
        <p className="muted" style={{ marginTop: "0.25rem", marginBottom: 0 }}>
          {t("billing.copied")}
        </p>
      ) : copyFeedback === "error" ? (
        <p className="muted" style={{ marginTop: "0.25rem", marginBottom: 0 }}>
          {t("billing.copyFailed")}
        </p>
      ) : null}
      {lastDeposit.invoiceUrl ? (
        <p>
          <button type="button" className="primary" onClick={() => openInvoicePaymentUrl(lastDeposit.invoiceUrl!)}>
            {t("billing.payInBrowser")}
          </button>
          <a
            href={lastDeposit.invoiceUrl}
            target="_blank"
            rel="noreferrer"
            style={{ marginLeft: "0.75rem" }}
          >
            {t("billing.openInvoice")}
          </a>
        </p>
      ) : null}
    </div>
  );
}
