import { useTranslation } from "react-i18next";
import type { BillingLedgerEntry } from "../hooks/useBillingQueries";
import { formatUsdCreditBalanceFixed8dp } from "../lib/billingFormat";
import { txExplorerUrl } from "../lib/chainExplorer";

type BillingLedgerPanelProps = {
  entries: BillingLedgerEntry[];
  loading: boolean;
  error: boolean;
};

function ledgerTypeKey(type: string): string {
  switch (type) {
    case "relayer_gas_rebalance":
      return "billing.ledgerTypeRelayerGas";
    case "platform_fee_manual":
      return "billing.ledgerTypePlatformFeeManual";
    case "platform_fee_external":
      return "billing.ledgerTypePlatformFeeExternal";
    case "crypto_deposit":
      return "billing.ledgerTypeCryptoDeposit";
    case "promo_signup":
      return "billing.ledgerTypePromoSignup";
    case "admin_adjust":
      return "billing.ledgerTypeAdminAdjust";
    case "subscription_purchase":
      return "billing.ledgerTypeSubscriptionPurchase";
    case "subscription_refund":
      return "billing.ledgerTypeSubscriptionRefund";
    default:
      return "billing.ledgerTypeOther";
  }
}

function refChainId(reference: Record<string, unknown>): number | null {
  const raw = reference.chainId;
  if (typeof raw === "number" && Number.isInteger(raw)) return raw;
  if (typeof raw === "string" && /^\d+$/.test(raw)) return Number(raw);
  return null;
}

function refTxHash(reference: Record<string, unknown>): string | null {
  const raw = reference.txHash;
  return typeof raw === "string" && raw.startsWith("0x") ? raw : null;
}

export function BillingLedgerPanel({ entries, loading, error }: BillingLedgerPanelProps) {
  const { t, i18n } = useTranslation();

  return (
    <div className="card stack">
      <div className="muted">{t("billing.ledgerTitle")}</div>
      {loading ? <p className="muted">{t("billing.ledgerLoading")}</p> : null}
      {error ? <p className="muted">{t("billing.ledgerLoadError")}</p> : null}
      {!loading && !error && entries.length === 0 ? (
        <p className="muted">{t("billing.ledgerEmpty")}</p>
      ) : null}
      {!loading && !error && entries.length > 0 ? (
        <ul className="stack" style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {entries.map((entry) => {
            const chainId = refChainId(entry.reference);
            const txHash = refTxHash(entry.reference);
            const explorer = chainId !== null && txHash ? txExplorerUrl(chainId, txHash) : null;
            const when = new Date(entry.createdAt);
            const whenLabel = Number.isFinite(when.getTime())
              ? when.toLocaleString(i18n.language)
              : entry.createdAt;
            const amountNum = Number(entry.amount);
            const amountLabel = formatUsdCreditBalanceFixed8dp(entry.amount);
            const signed =
              Number.isFinite(amountNum) && amountNum > 0
                ? `+${amountLabel}`
                : amountLabel;

            return (
              <li
                key={entry.id}
                className="billing-ledger-row"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: "0.75rem",
                  alignItems: "flex-start",
                  padding: "0.5rem 0",
                  borderBottom: "1px solid var(--arus-border, rgba(255,255,255,0.08))",
                }}
              >
                <div>
                  <div>{t(ledgerTypeKey(entry.type))}</div>
                  <div className="muted" style={{ fontSize: "0.85rem" }}>
                    {whenLabel}
                  </div>
                  {explorer ? (
                    <a href={explorer} target="_blank" rel="noreferrer" style={{ fontSize: "0.85rem" }}>
                      {t("billing.ledgerViewTx")}
                    </a>
                  ) : null}
                </div>
                <div
                  style={{
                    fontVariantNumeric: "tabular-nums",
                    color:
                      Number.isFinite(amountNum) && amountNum < 0
                        ? "var(--arus-danger, #e57373)"
                        : undefined,
                  }}
                >
                  {signed} USD
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
