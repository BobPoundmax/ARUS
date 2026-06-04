import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { ChainHistorySegment, PositionChainHistoryGroup } from "../types/chainHistory";
import {
  formatArpLabel,
  formatDateTime,
  formatPoolFee,
  formatSignedPct,
  formatUsdRational,
  segmentFeePctAtClose,
  segmentNetPctAtClose,
  segmentValueChangePct,
  segmentVolumePctAtClose,
  shortenAddress,
} from "../lib/chainHistoryDisplay";

function SegmentRow({
  seg,
  perf,
  busy,
  onDelete,
}: {
  seg: ChainHistorySegment;
  perf: PositionChainHistoryGroup["performance"];
  busy: boolean;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const delta = segmentValueChangePct(seg, perf);
  const deltaClass =
    delta !== null && delta >= 0 ? "performance-positive" : delta !== null ? "performance-negative" : "";
  const volumePct = segmentVolumePctAtClose(seg);
  const feePct = segmentFeePctAtClose(seg);
  const netPct = segmentNetPctAtClose(seg);
  const pctClass = (v: number | null) =>
    v !== null && v >= 0 ? "performance-positive" : v !== null ? "performance-negative" : "";

  return (
    <tr>
      <td className="position-chain-col--sticky position-chain-col--nft">#{seg.nftTokenId}</td>
      <td className="position-chain-col--startDate">{formatDateTime(seg.startedAt)}</td>
      <td className="position-chain-col--endDate">
        {seg.endedAt ? formatDateTime(seg.endedAt) : t("chainHistory.activeBadge")}
      </td>
      <td className="position-chain-col--startValue">{formatUsdRational(seg.startUsd)}</td>
      <td className="position-chain-col--endValue">
        {seg.endUsd || seg.endedAt ? formatUsdRational(seg.endUsd) : "—"}
      </td>
      <td className={`position-chain-col--valueChange ${deltaClass}`}>{formatSignedPct(delta)}</td>
      <td className={`position-chain-col--volumePct ${pctClass(volumePct)}`}>
        {formatSignedPct(volumePct)}
      </td>
      <td className={`position-chain-col--feePct ${pctClass(feePct)}`}>
        {formatSignedPct(feePct)}
      </td>
      <td className={`position-chain-col--netPct ${pctClass(netPct)}`}>
        {formatSignedPct(netPct)}
      </td>
      <td className="position-chain-col--fees">{formatUsdRational(seg.feesEarnedUsd)}</td>
      <td className="position-chain-col--arp">
        {seg.feeApr !== null ? formatArpLabel(seg.feeApr) : "—"}
      </td>
      <td>{seg.closeReason ?? "—"}</td>
      <td>
        <button type="button" disabled={busy} onClick={onDelete}>
          {t("chainHistory.delete")}
        </button>
      </td>
    </tr>
  );
}

export function ChainHistoryPositionCard({
  position,
  busyKey,
  onDeleteSegment,
  onToggleRecovery,
  onDeletePosition,
}: {
  position: PositionChainHistoryGroup;
  busyKey: string | null;
  onDeleteSegment: (positionId: string, segmentIndex: number) => void;
  onToggleRecovery?: (positionId: string, currentlyRecovering: boolean) => void;
  onDeletePosition?: (positionId: string) => void;
}) {
  const { t } = useTranslation();
  const poolLabel =
    position.poolToken0 || position.poolToken1
      ? `${shortenAddress(position.poolToken0)} / ${shortenAddress(position.poolToken1)}`
      : "—";
  const feeLabel = formatPoolFee(position.poolFee);
  const perf = position.performance;
  const showRecoveryToggle =
    Boolean(onToggleRecovery) &&
    (position.recovering === true || position.recoveryActionable === true);
  const recoveryHintKey =
    position.recoveryLastFailureReason === "insufficient_wallet"
      ? "chainHistory.recoveryInsufficientWallet"
      : position.recoveryLastFailureReason === "max_attempts"
        ? "chainHistory.recoveryMaxAttempts"
        : null;

  return (
    <details className="chain-history-card">
      <summary className="chain-history-card-summary">
        <div className="chain-history-card-header">
          <Link to={`/positions/${position.positionId}`} className="chain-history-card-title">
            {position.positionLabel || position.positionId.slice(0, 8)}
          </Link>
          <div className="chain-history-card-badges">
            {position.recovering ? (
              <span className="chain-history-tag chain-history-tag--active">
                {t("positions.list.recoveringBadge")}
              </span>
            ) : position.hasActiveSegment ? (
              <span className="chain-history-tag chain-history-tag--active">
                {t("chainHistory.activeBadge")}
              </span>
            ) : (
              <span className="chain-history-tag chain-history-tag--closed">
                {t("chainHistory.closedBadge")}
              </span>
            )}
            <span className="muted chain-history-card-segments">
              {t("chainHistory.segmentsCount", { count: position.segments.length })}
            </span>
          </div>
        </div>
        <div className="chain-history-card-meta muted">
          <span>{t("chainHistory.colChain")} {position.chainId}</span>
          <span>{poolLabel}</span>
          <span>
            {t("chainHistory.poolFee")} {feeLabel}
          </span>
        </div>
        {showRecoveryToggle || onDeletePosition ? (
          <div className="chain-history-lifecycle-actions" onClick={(e) => e.preventDefault()}>
            {showRecoveryToggle ? (
              <>
                <button
                  type="button"
                  className={
                    position.recovering ? "rebalance-toggle-enabled" : "rebalance-toggle-disabled"
                  }
                  disabled={Boolean(busyKey)}
                  title={
                    position.recovering
                      ? t("chainHistory.stopRecovery")
                      : t("chainHistory.startRecovery")
                  }
                  onClick={() =>
                    onToggleRecovery!(position.positionId, position.recovering === true)
                  }
                >
                  {position.recovering
                    ? t("chainHistory.stopRecovery")
                    : t("chainHistory.startRecovery")}
                </button>
                {recoveryHintKey ? (
                  <span className="muted" style={{ fontSize: "0.85rem" }}>
                    {t(recoveryHintKey)}
                  </span>
                ) : null}
              </>
            ) : null}
            {onDeletePosition ? (
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={() => onDeletePosition(position.positionId)}
              >
                {t("chainHistory.deletePosition")}
              </button>
            ) : null}
          </div>
        ) : null}
      </summary>

      <div className="chain-history-card-body">
        <div className="position-chain-summary">
          <div className="position-chain-summary-item">
            <span className="muted">{t("positions.detail.chainStart")}</span>
            <span>{formatUsdRational(position.chainStartUsd)}</span>
          </div>
          {perf?.hasUsd ? (
            <>
              <div className="position-chain-summary-item">
                <span className="muted">{t("positions.detail.chainFeePct")}</span>
                <span className="performance-positive">{formatSignedPct(perf.feePct)}</span>
              </div>
              <div className="position-chain-summary-item">
                <span className="muted">{t("positions.detail.chainFeeArp")}</span>
                <span>{formatArpLabel(perf.chainFeeApr ?? perf.feeApr)}</span>
              </div>
            </>
          ) : null}
        </div>

        <div
          className="position-chain-table-scroll"
          tabIndex={0}
          aria-label={t("positions.detail.chainTableScrollHint")}
        >
          <table className="position-chain-table">
            <thead>
              <tr>
                <th className="position-chain-col--sticky">{t("chainHistory.colNft")}</th>
                <th>{t("chainHistory.colStart")}</th>
                <th>{t("chainHistory.colEnd")}</th>
                <th>{t("positions.detail.chainColStartValue")}</th>
                <th>{t("positions.detail.chainColEndValue")}</th>
                <th>{t("positions.detail.chainColValueChange")}</th>
                <th>{t("positions.detail.chainColVolumePct")}</th>
                <th>{t("positions.detail.chainColFeePct")}</th>
                <th>{t("positions.detail.chainColNetPct")}</th>
                <th>{t("positions.detail.chainColFees")}</th>
                <th>{t("chainHistory.colApr")}</th>
                <th>{t("chainHistory.colReason")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {position.segments.map((seg) => {
                const rowKey = `${seg.positionId}:${seg.segmentIndex}`;
                return (
                  <SegmentRow
                    key={rowKey}
                    seg={seg}
                    perf={perf}
                    busy={busyKey === rowKey}
                    onDelete={() => onDeleteSegment(seg.positionId, seg.segmentIndex)}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  );
}
