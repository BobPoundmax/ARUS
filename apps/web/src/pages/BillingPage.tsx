import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { BillingTopUpPanel } from "../components/BillingTopUpPanel";
import { BillingLedgerPanel } from "../components/BillingLedgerPanel";
import { SubscriptionPlansPanel } from "../components/SubscriptionPlansPanel";
import {
  apiFetch,
  ME_SYNCED_EVENT,
  notifyMeSynced,
  SESSION_READY_EVENT,
} from "../lib/api";
import { formatUsdCreditBalanceFixed8dp } from "../lib/billingFormat";
import { useBillingLedger } from "../hooks/useBillingQueries";
import { subscriptionQueryKeys, type SubscriptionState } from "../hooks/useSubscriptionQueries";
import { writeCachedPkWallet } from "../lib/walletCache";

type MeWallet = { mode: string; executorAddress: string } | null;
type MeProfile = { uiDefaultChainId?: number } | null;
type MeBilling = { usdCreditBalance: string };

function isSubscriptionState(raw: unknown): raw is SubscriptionState {
  if (!raw || typeof raw !== "object") return false;
  const o = raw as Record<string, unknown>;
  return (
    typeof o.tier === "string" &&
    Array.isArray(o.plans) &&
    o.plans.every(
      (p) =>
        p &&
        typeof p === "object" &&
        typeof (p as { tier?: unknown }).tier === "string",
    )
  );
}

export function BillingPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [meLoading, setMeLoading] = useState(true);
  const [usdCreditBalance, setUsdCreditBalance] = useState<string | null>(null);
  const [uiChainId, setUiChainId] = useState(8453);
  const ledgerQ = useBillingLedger(20, !meLoading);
  const refetchLedger = ledgerQ.refetch;

  const refreshMe = useCallback(async () => {
    setMeLoading(true);
    try {
      const res = await apiFetch("/me");
      if (!res.ok) {
        writeCachedPkWallet(null);
        setUsdCreditBalance(null);
        setUiChainId(8453);
        return;
      }
      const data = (await res.json()) as {
        wallet: MeWallet;
        profile: MeProfile;
        billing?: MeBilling;
        subscription?: unknown;
      };
      if (data.wallet?.mode === "pk") {
        writeCachedPkWallet({ mode: "pk", executorAddress: data.wallet.executorAddress });
      } else {
        writeCachedPkWallet(null);
      }
      setUsdCreditBalance(data.billing?.usdCreditBalance ?? null);
      setUiChainId(data.profile?.uiDefaultChainId ?? 8453);
      if (isSubscriptionState(data.subscription)) {
        queryClient.setQueryData(subscriptionQueryKeys.subscription, data.subscription);
      }
      notifyMeSynced();
    } finally {
      setMeLoading(false);
    }
  }, [queryClient]);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  useEffect(() => {
    const handler = () => {
      void refreshMe();
      void refetchLedger();
    };
    window.addEventListener(SESSION_READY_EVENT, handler);
    window.addEventListener(ME_SYNCED_EVENT, handler);
    return () => {
      window.removeEventListener(SESSION_READY_EVENT, handler);
      window.removeEventListener(ME_SYNCED_EVENT, handler);
    };
  }, [refreshMe, refetchLedger]);

  return (
    <div className="stack">
      <h2>{t("billing.pageTitle")}</h2>

      <div className="card stack">
        <SubscriptionPlansPanel meLoading={meLoading} onSubscriptionUpdated={refreshMe} />
      </div>

      <div className="card stack">
        <div className="muted">{t("billing.sectionTitle")}</div>
        <p>
          <strong>{t("billing.balance")}</strong>{" "}
          {meLoading ? (
            <span className="muted">{t("settings.walletLoading")}</span>
          ) : usdCreditBalance !== null ? (
            <span>{formatUsdCreditBalanceFixed8dp(usdCreditBalance)} USD</span>
          ) : (
            <span className="muted">—</span>
          )}
        </p>
        <BillingTopUpPanel uiChainId={uiChainId} meLoading={meLoading} onBalanceUpdated={refreshMe} />
      </div>

      <BillingLedgerPanel
        entries={ledgerQ.data ?? []}
        loading={ledgerQ.isLoading}
        error={ledgerQ.isError}
      />
    </div>
  );
}
