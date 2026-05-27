import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  tierRank,
  useClearSubscriptionSchedule,
  usePurchaseSubscription,
  useScheduleSubscriptionDowngrade,
  useSetSubscriptionAutoRenew,
  useSubscription,
  type SubscriptionPlanCatalogEntry,
  type SubscriptionTier,
} from "../hooks/useSubscriptionQueries";
import { formatUsdCreditHeader2dp } from "../lib/billingFormat";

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
  storedTier,
  renewalTier,
  scheduledChange,
  busy,
  isActivePaid,
  autoRenew,
  expiresAt,
  autoRenewBusy,
  onPurchase,
  onScheduleDowngrade,
  onClearSchedule,
  onAutoRenewChange,
  onCancel,
}: {
  plan: SubscriptionPlanCatalogEntry;
  currentTier: SubscriptionTier;
  storedTier: SubscriptionTier;
  renewalTier: SubscriptionTier | null;
  scheduledChange: boolean;
  busy: boolean;
  isActivePaid: boolean;
  autoRenew: boolean;
  expiresAt: string | null;
  autoRenewBusy: boolean;
  onPurchase: (tier: "club" | "unlimited") => void;
  onScheduleDowngrade: (tier: "club" | "free") => void;
  onClearSchedule: () => void;
  onAutoRenewChange: (enabled: boolean) => void;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const isCurrent = plan.tier === currentTier;
  const isPaid = plan.tier === "club" || plan.tier === "unlimited";
  const canUpgrade = isPaid && tierRank(plan.tier) > tierRank(currentTier);
  const canScheduleDowngrade =
    isActivePaid && tierRank(plan.tier) < tierRank(storedTier);
  const isScheduledTarget = scheduledChange && renewalTier === plan.tier;
  const showPaidActions = isCurrent && isPaid && isActivePaid;
  const expiresLabel = expiresAt
    ? new Date(expiresAt).toLocaleString(i18n.language)
    : null;

  return (
    <div className={`subscription-plan-card${isCurrent ? " subscription-plan-card-current" : ""}`}>
      <div className="subscription-plan-card-header">
        <strong>{t(tierLabelKey(plan.tier))}</strong>
        {isCurrent ? <span className="subscription-plan-badge">{t("subscription.currentPlan")}</span> : null}
      </div>
      {isCurrent && scheduledChange && renewalTier && expiresLabel ? (
        <p className="muted subscription-plan-note">
          {t("subscription.scheduledChangeBadge", {
            tier: t(tierLabelKey(renewalTier)),
            date: expiresLabel,
          })}
        </p>
      ) : null}
      <ul className="subscription-plan-features">
        <li>{t("subscription.feeOnLpFees", { percent: plan.feePercent })}</li>
        <li>{slotsLabel(t, plan.maxSlots)}</li>
        {plan.priceUsd !== null ? (
          <li>
            {t("subscription.pricePerPeriod", {
              price: formatUsdCreditHeader2dp(plan.priceUsd),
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
          {busy ? t("subscription.purchasing") : t("subscription.upgrade")}
        </button>
      ) : null}
      {canScheduleDowngrade && isScheduledTarget ? (
        <button
          type="button"
          className="subscription-plan-cancel"
          disabled={busy}
          onClick={onClearSchedule}
        >
          {t("subscription.cancelScheduledChange")}
        </button>
      ) : null}
      {canScheduleDowngrade && !isScheduledTarget ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => onScheduleDowngrade(plan.tier as "club" | "free")}
        >
          {t("subscription.switchOnRenewal")}
        </button>
      ) : null}
      {showPaidActions ? (
        <div className="subscription-plan-card-actions">
          <label className="subscription-plan-auto-renew">
            <input
              type="checkbox"
              checked={autoRenew}
              disabled={autoRenewBusy}
              onChange={(e) => onAutoRenewChange(e.target.checked)}
            />
            <span>{t("subscription.autoRenew")}</span>
          </label>
          {autoRenew ? (
            <button
              type="button"
              className="subscription-plan-cancel"
              disabled={autoRenewBusy}
              onClick={onCancel}
            >
              {t("subscription.cancelSubscription")}
            </button>
          ) : expiresLabel ? (
            <p className="muted subscription-plan-note">{t("subscription.willNotRenew", { date: expiresLabel })}</p>
          ) : null}
        </div>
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
  const scheduleM = useScheduleSubscriptionDowngrade();
  const clearScheduleM = useClearSubscriptionSchedule();
  const autoRenewM = useSetSubscriptionAutoRenew();
  const [status, setStatus] = useState<string | null>(null);

  const busy =
    purchaseM.isPending ||
    scheduleM.isPending ||
    clearScheduleM.isPending ||
    autoRenewM.isPending;

  async function handlePurchase(tier: "club" | "unlimited") {
    const sub = subQ.data;
    if (sub?.isActivePaid && sub.expiresAt) {
      const plan = sub.plans.find((p) => p.tier === tier);
      const price = plan?.priceUsd ? formatUsdCreditHeader2dp(plan.priceUsd) : "";
      if (
        !window.confirm(
          t("subscription.upgradeConfirm", {
            tier: t(tierLabelKey(tier)),
            price,
          }),
        )
      ) {
        return;
      }
    }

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

  async function handleScheduleDowngrade(tier: "club" | "free") {
    const sub = subQ.data;
    if (!sub?.expiresAt) return;

    const date = new Date(sub.expiresAt).toLocaleString(i18n.language);
    const plan = sub.plans.find((p) => p.tier === tier);
    const price =
      tier === "free" || !plan?.priceUsd
        ? t("subscription.switchOnRenewalFreePrice")
        : formatUsdCreditHeader2dp(plan.priceUsd);

    if (
      !window.confirm(
        t("subscription.switchOnRenewalConfirm", {
          currentTier: t(tierLabelKey(sub.tier)),
          targetTier: t(tierLabelKey(tier)),
          date,
          price,
        }),
      )
    ) {
      return;
    }

    setStatus(null);
    try {
      await scheduleM.mutateAsync(tier);
      onSubscriptionUpdated?.();
      setStatus(t("subscription.scheduleSuccess"));
    } catch (e) {
      const msg = e instanceof Error ? e.message : t("errors.generic");
      if (msg === "subscription_schedule_not_allowed") {
        setStatus(t("subscription.scheduleNotAllowed"));
      } else if (msg === "subscription_not_active") {
        setStatus(t("subscription.scheduleNotActive"));
      } else {
        setStatus(msg);
      }
    }
  }

  async function handleClearSchedule() {
    setStatus(null);
    try {
      await clearScheduleM.mutateAsync();
      onSubscriptionUpdated?.();
      setStatus(t("subscription.clearScheduleSuccess"));
    } catch (e) {
      setStatus(e instanceof Error ? e.message : t("errors.generic"));
    }
  }

  async function handleAutoRenewChange(enabled: boolean) {
    setStatus(null);
    try {
      await autoRenewM.mutateAsync(enabled);
      onSubscriptionUpdated?.();
      setStatus(t("subscription.autoRenewSaved"));
    } catch (e) {
      setStatus(e instanceof Error ? e.message : t("errors.generic"));
    }
  }

  async function handleCancel() {
    const sub = subQ.data;
    if (!sub?.expiresAt) return;

    const date = new Date(sub.expiresAt).toLocaleString(i18n.language);
    if (!window.confirm(t("subscription.cancelConfirm", { date }))) return;

    setStatus(null);
    try {
      await autoRenewM.mutateAsync(false);
      onSubscriptionUpdated?.();
      setStatus(t("subscription.cancelSuccess"));
    } catch (e) {
      setStatus(e instanceof Error ? e.message : t("errors.generic"));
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
                storedTier={sub.storedTier}
                renewalTier={sub.renewalTier}
                scheduledChange={sub.scheduledChange}
                busy={busy}
                isActivePaid={sub.isActivePaid}
                autoRenew={sub.autoRenew}
                expiresAt={sub.expiresAt}
                autoRenewBusy={autoRenewM.isPending}
                onPurchase={handlePurchase}
                onScheduleDowngrade={(tier) => {
                  void handleScheduleDowngrade(tier);
                }}
                onClearSchedule={() => {
                  void handleClearSchedule();
                }}
                onAutoRenewChange={(enabled) => {
                  void handleAutoRenewChange(enabled);
                }}
                onCancel={() => {
                  void handleCancel();
                }}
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
              <li>{t("subscription.infoDowngradeOnRenewal")}</li>
            </ul>
          </div>
        </>
      ) : null}

      {status ? <p className="muted">{status}</p> : null}
    </div>
  );
}
