import type { TFunction } from "i18next";

export function formatRebalanceWorkerError(
  code: string | null | undefined,
  t: TFunction,
): string {
  if (!code) return t("positions.detail.actionError");
  if (code === "rebalance_mint_below_deposit_threshold") {
    return t("positions.rebalanceConfirm.belowDepositThreshold");
  }
  if (code === "nft_tracking_drift") {
    return t("positions.rebalanceConfirm.nftTrackingDrift");
  }
  if (code === "insufficient_credit_for_rebalance") {
    return t("billing.insufficientCreditRebalance");
  }
  return code;
}

export type RebalancePollState = "in_flight" | "done" | "failed";
