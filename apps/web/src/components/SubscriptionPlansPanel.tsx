import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  tierRank,
  usePurchaseSubscription,
  useSubscription,
  type SubscriptionPlanCatalogEntry,
  type SubscriptionTier,
} from "../hooks/useSubscriptionQueries";
import { formatUsdCreditBalanceFixed8dp } from "../lib/billingFormat";

type SubscriptionPlansPanelProps = {
  meLoading?: boolean;
  onSubscriptionUpdated?: () => void;
};

function tierLabelKey(tier: SubscriptionTier): string {
  return `subscription.tier.${tier}`;
}

function slotsLabel(t: (key: string, opts?: Record<string, unknown>) => string, maxSlots: number | null): string {
  if (maxSlots === null) return t("subscription.slotsUnlimited");
  return t("subscription.slotsCount", { count: maxSlots });
}

function PlanCard({
  plan,
  currentTier,
  busy,
  onPurchase,
}: {
  plan: SubscriptionPlanCatalogEntry;
  currentTier: SubscriptionTier;
  busy: boolean;
  onPurchase: (tier: "club" | "unlimited") => void;
}) {
  const { t } = useTranslation();
  const isCurrent = plan.tier === currentTier;
  const isPaid = plan.tier === "club" || plan.tier === "unlimited";
  const canUpgrade = isPaid && tierRank(plan.tier) > tierRank(currentTier);

  return (
    <div className={`subscription-plan-card${isCurrent ? " subscription-plan-card-current" : ""}`}>
      <div className="subscription-plan-card-header">
        <strong>{t(tierLabelKey(plan.tier))}</strong>
        {isCurrent ? <span className="subscription-plan-badge">{t("subscription.currentPlan")}</span> : null}
      </div>
      <ul className="subscription-plan-features">
        <li>{t("subscription.feeOnLpFees", { percent: plan.feePercent })}</li>
        <li>{slotsLabel(t, plan.maxSlots)}</li>
        {plan.priceUsd !== null ? (
          <li>
            {t("subscription.pricePerPeriod", {
              price: formatUsdCreditBalanceFixed8dp(plan.priceUsd),
              days: plan.periodDays,
            })}
          </li>
        ) : (
          <li>{t("subscription.includedOnSignup")}</li>
        )}
      </ul>
      {canUpgrade ? (
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => onPurchase(plan.tier as "club" | "unlimited")}
        >
          {busy ? t("subscription.purchasing") : t("subscription.subscribe")}
        </button>
      ) : null}
      {isCurrent && plan.tier === "free" ? (
        <p className="muted subscription-plan-note">{t("subscription.freeAlwaysAvailable")}</p>
      ) : null}
    </div>
  );
}

export function SubscriptionPlansPanel({ meLoading = false, onSubscriptionUpdated }: SubscriptionPlansPanelProps) {
  const { t, i18n } = useTranslation();
  const subQ = useSubscription(!meLoading);
  const purchaseM = usePurchaseSubscription();
  const [status, setStatus] = useState<string | null>(null);

  async function handlePurchase(tier: "club" | "unlimited") {
    setStatus(null);
    try {
      await purchaseM.mutateAsync(tier);
      onSubscriptionUpdated?.();
      setStatus(t("subscription.purchaseSuccess"));
    } catch (e) {
      const msg = e instanceof Error ? e.message : t("errors.generic");
      if (msg === "insufficient_credit_for_subscription") {
        setStatus(t("subscription.insufficientCredit"));
      } else if (msg === "subscription_upgrade_not_allowed") {
        setStatus(t("subscription.upgradeNotAllowed"));
      } else {
        setStatus(msg);
      }
    }
  }

  const sub = subQ.data;
  const plans = sub?.plans ?? [];

  return (
    <div className="stack subscription-plans-panel">
      <div>
        <h3 style={{ margin: "0 0 0.35rem" }}>{t("subscription.title")}</h3>
        <p className="muted" style={{ margin: 0, fontSize: "0.9rem" }}>
          {t("subscription.summary")}
        </p>
      </div>

      {subQ.isLoading || meLoading ? <p className="muted">{t("subscription.loading")}</p> : null}
      {subQ.isError ? <p className="muted">{t("subscription.loadError")}</p> : null}

      {!subQ.isLoading && !meLoading && sub ? (
        <>
          {sub.isActivePaid && sub.expiresAt ? (
            <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
              {t("subscription.activeUntil", {
                tier: t(tierLabelKey(sub.tier)),
                date: new Date(sub.expiresAt).toLocaleString(i18n.language),
              })}
            </p>
          ) : null}

          <div className="subscription-plans-grid">
            {plans.map((plan) => (
              <PlanCard
                key={plan.tier}
                plan={plan}
                currentTier={sub.tier}
                busy={purchaseM.isPending}
                onPurchase={handlePurchase}
              />
            ))}
          </div>

          <div className="subscription-info-block muted">
            <p style={{ margin: "0 0 0.35rem" }}>{t("subscription.infoTitle")}</p>
            <ul style={{ margin: 0, paddingLeft: "1.1rem", fontSize: "0.875rem" }}>
              <li>{t("subscription.infoFree")}</li>
              <li>{t("subscription.infoClub")}</li>
              <li>{t("subscription.infoUnlimited")}</li>
              <li>{t("subscription.infoUpgradeRefund")}</li>
            </ul>
          </div>
        </>
      ) : null}

      {status ? <p className="muted">{status}</p> : null}
    </div>
  );
}
