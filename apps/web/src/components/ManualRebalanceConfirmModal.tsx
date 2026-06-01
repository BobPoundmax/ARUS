import { useTranslation } from "react-i18next";

export type RebalancePreview = {
  mode: "pk" | "wc";
  autoRebalanceEnabled: boolean;
  useWorkerQueue: boolean;
  chainId: number;
  currentTickLower: number | null;
  currentTickUpper: number | null;
  poolTick: number | null;
  newTickLower: number | null;
  newTickUpper: number | null;
  bufferTicks: number;
  bufferInsideEnabled: boolean;
  bufferInsideTicks: number;
  ticksBelowPrice: number;
  ticksAbovePrice: number;
  preMintSwapMode: "heuristic" | "exact";
  txCount: number;
  usdCreditBalance: string | null;
  estimatedFeeUsd: string | null;
};

type ManualRebalanceConfirmModalProps = {
  open: boolean;
  preview: RebalancePreview | null;
  loading: boolean;
  error: string | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

function tickRangeLabel(lower: number | null, upper: number | null): string {
  if (lower === null || upper === null) return "—";
  return `${lower} … ${upper}`;
}

export function ManualRebalanceConfirmModal({
  open,
  preview,
  loading,
  error,
  busy,
  onConfirm,
  onCancel,
}: ManualRebalanceConfirmModalProps) {
  const { t } = useTranslation();

  if (!open) return null;

  return (
    <div className="arus-modal-backdrop" role="presentation" onClick={busy ? undefined : onCancel}>
      <div className="arus-modal" role="dialog" onClick={(e) => e.stopPropagation()}>
        <h2>{t("positions.rebalanceConfirm.title")}</h2>
        <p className="muted">{t("positions.rebalanceConfirm.subtitle")}</p>

        {loading ? <p className="muted">{t("positions.rebalanceConfirm.loading")}</p> : null}
        {error ? <p className="muted">{error}</p> : null}

        {preview && !loading ? (
          <dl className="arus-modal-dl">
            <div>
              <dt>{t("positions.rebalanceConfirm.mode")}</dt>
              <dd>{preview.mode === "pk" ? t("positions.rebalanceConfirm.modePk") : t("positions.rebalanceConfirm.modeWc")}</dd>
            </div>
            <div>
              <dt>{t("positions.rebalanceConfirm.execution")}</dt>
              <dd>
                {preview.useWorkerQueue
                  ? t("positions.rebalanceConfirm.executionWorker")
                  : t("positions.rebalanceConfirm.executionDirect")}
              </dd>
            </div>
            <div>
              <dt>{t("positions.rebalanceConfirm.currentRange")}</dt>
              <dd>{tickRangeLabel(preview.currentTickLower, preview.currentTickUpper)}</dd>
            </div>
            <div>
              <dt>{t("positions.rebalanceConfirm.newRange")}</dt>
              <dd>{tickRangeLabel(preview.newTickLower, preview.newTickUpper)}</dd>
            </div>
            <div>
              <dt>{t("positions.rebalanceConfirm.bufferTicks")}</dt>
              <dd>{preview.bufferTicks}</dd>
            </div>
            {preview.bufferInsideEnabled ? (
              <div>
                <dt>{t("positions.rebalanceConfirm.bufferInsideTicks")}</dt>
                <dd>{preview.bufferInsideTicks}</dd>
              </div>
            ) : null}
            <div>
              <dt>{t("positions.rebalanceConfirm.ticksBelowAbove")}</dt>
              <dd>
                {preview.ticksBelowPrice} / {preview.ticksAbovePrice}
              </dd>
            </div>
            <div>
              <dt>{t("positions.rebalanceConfirm.preMintSwap")}</dt>
              <dd>{preview.preMintSwapMode}</dd>
            </div>
            <div>
              <dt>{t("positions.rebalanceConfirm.txCount")}</dt>
              <dd>{preview.txCount}</dd>
            </div>
            {preview.estimatedFeeUsd ? (
              <div>
                <dt>{t("positions.rebalanceConfirm.estimatedFee")}</dt>
                <dd>${preview.estimatedFeeUsd}</dd>
              </div>
            ) : null}
            {preview.usdCreditBalance ? (
              <div>
                <dt>{t("positions.rebalanceConfirm.creditBalance")}</dt>
                <dd>${preview.usdCreditBalance}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}

        <p className="muted arus-modal-warning">{t("positions.rebalanceConfirm.warning")}</p>

        <div className="arus-modal-actions">
          <button type="button" disabled={busy} onClick={onCancel}>
            {t("positions.rebalanceConfirm.cancel")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || loading || !preview || Boolean(error)}
            onClick={onConfirm}
          >
            {busy ? t("positions.rebalanceConfirm.confirmBusy") : t("positions.rebalanceConfirm.confirm")}
          </button>
        </div>
      </div>
    </div>
  );
}
