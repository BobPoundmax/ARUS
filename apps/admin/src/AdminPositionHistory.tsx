import type { AdminPositionChainHistory, ChainHistorySegment } from "./types";
import {
  formatArpLabel,
  formatDateTime,
  formatPoolFee,
  formatSignedPct,
  formatUsdRational,
  segmentValueChangePct,
  shortenAddress,
} from "./lib/chainHistoryDisplay";

function PositionCard({ position }: { position: AdminPositionChainHistory }) {
  const poolLabel =
    position.poolToken0 || position.poolToken1
      ? `${shortenAddress(position.poolToken0)} / ${shortenAddress(position.poolToken1)}`
      : "—";
  const feeLabel = formatPoolFee(position.poolFee);
  const perf = position.performance;

  return (
    <details className="admin-position-card">
      <summary className="admin-position-card-summary">
        <div className="admin-position-card-header">
          <span className="admin-position-card-title">
            {position.positionLabel || position.positionId.slice(0, 8)}
          </span>
          <div className="admin-position-card-badges">
            {position.hasActiveSegment ? <span className="admin-tag">active</span> : null}
            <span className="admin-muted admin-position-card-segments">
              {position.segments.length} segment{position.segments.length === 1 ? "" : "s"}
            </span>
          </div>
        </div>
        <div className="admin-history-item-meta">
          <span>Chain {position.chainId}</span>
          <span>{poolLabel}</span>
          <span>Fee {feeLabel}</span>
        </div>
        <div className="admin-history-item-hint admin-mono">{position.positionId}</div>
      </summary>

      <div className="admin-position-card-body">
        <div className="admin-position-chain-summary">
          <div className="admin-position-chain-summary-item">
            <span className="admin-kv-label">Chain start</span>
            <span>{formatUsdRational(position.chainStartUsd)}</span>
          </div>
          {perf?.hasUsd ? (
            <>
              <div className="admin-position-chain-summary-item">
                <span className="admin-kv-label">Fees</span>
                <span className="admin-pct-positive">{formatSignedPct(perf.feePct)}</span>
              </div>
              <div className="admin-position-chain-summary-item">
                <span className="admin-kv-label">Chain APR</span>
                <span>{formatArpLabel(perf.chainFeeApr ?? perf.feeApr)}</span>
              </div>
            </>
          ) : null}
        </div>

        <div className="admin-chain-table-scroll">
          <table className="admin-chain-table">
            <thead>
              <tr>
                <th className="admin-chain-col--sticky">NFT</th>
                <th>Opened</th>
                <th>Closed</th>
                <th>Start</th>
                <th>End</th>
                <th>Δ%</th>
                <th>Fees</th>
                <th>Fee %</th>
                <th>APR</th>
                <th>Reason</th>
                <th>Idx</th>
              </tr>
            </thead>
            <tbody>
              {position.segments.map((seg) => (
                <SegmentRow key={`${seg.positionId}-${seg.segmentIndex}`} seg={seg} perf={perf} />
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </details>
  );
}

function SegmentRow({
  seg,
  perf,
}: {
  seg: ChainHistorySegment;
  perf: AdminPositionChainHistory["performance"];
}) {
  const delta = segmentValueChangePct(seg, perf);
  const deltaClass =
    delta !== null && delta >= 0 ? "admin-pct-positive" : delta !== null ? "admin-pct-negative" : "";

  return (
    <tr>
      <td className="admin-chain-col--sticky admin-mono">#{seg.nftTokenId}</td>
      <td>{formatDateTime(seg.startedAt)}</td>
      <td>{seg.endedAt ? formatDateTime(seg.endedAt) : "active"}</td>
      <td>{formatUsdRational(seg.startUsd)}</td>
      <td>{seg.endedAt ? formatUsdRational(seg.endUsd) : "—"}</td>
      <td className={deltaClass}>{formatSignedPct(delta)}</td>
      <td>{formatUsdRational(seg.feesEarnedUsd)}</td>
      <td>{formatSignedPct(seg.feeReturnPct)}</td>
      <td>{seg.feeApr !== null ? formatArpLabel(seg.feeApr) : "—"}</td>
      <td>{seg.closeReason ?? "—"}</td>
      <td className="admin-mono">{seg.segmentIndex}</td>
    </tr>
  );
}

export function AdminPositionHistory({
  positions,
  loading,
  error,
}: {
  positions: AdminPositionChainHistory[];
  loading: boolean;
  error: string | null;
}) {
  if (loading) return <p className="admin-muted">Loading position history…</p>;
  if (error) return <p className="admin-error">{error}</p>;
  if (positions.length === 0) return <p className="admin-muted">No position history</p>;

  return (
    <div className="admin-position-history">
      {positions.map((position) => (
        <PositionCard key={position.positionId} position={position} />
      ))}
    </div>
  );
}
