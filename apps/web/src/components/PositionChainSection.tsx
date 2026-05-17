import { useTranslation } from "react-i18next";
import { parseUsdRational, usdRationalToNumber } from "@arus/domain";
import { formatSignedPct, formatArpLabel } from "../lib/positionPerformanceDisplay";
import type { PositionPerformanceDto } from "../lib/positionPerformanceDisplay";

type ChainSegment = {
  nftTokenId: string;
  startedAt: string;
  endedAt: string | null;
  startUsd: unknown;
  endUsd: unknown;
  feesEarnedUsd: unknown;
  ilPctAtClose: number | null;
  feeReturnPct: number | null;
  feeApr: number | null;
  closeReason: string | null;
};

function formatUsdRational(raw: unknown): string {
  const r = parseUsdRational(raw);
  const n = usdRationalToNumber(r);
  if (n === null) return "—";
  return `$${n.toFixed(2)}`;
}

function parseChain(automation: unknown): {
  chainStartedAt: string;
  chainStartUsd: unknown;
  segments: ChainSegment[];
} | null {
  if (!automation || typeof automation !== "object") return null;
  const chain = (automation as Record<string, unknown>).positionChain;
  if (!chain || typeof chain !== "object") return null;
  const o = chain as Record<string, unknown>;
  if (!Array.isArray(o.segments)) return null;
  return {
    chainStartedAt: String(o.chainStartedAt ?? ""),
    chainStartUsd: o.chainStartUsd,
    segments: o.segments as ChainSegment[],
  };
}

type Props = {
  automation: unknown;
  performance: PositionPerformanceDto | null | undefined;
};

export function PositionChainSection({ automation, performance }: Props) {
  const { t } = useTranslation();
  const chain = parseChain(automation);
  if (!chain || chain.segments.length === 0) return null;

  return (
    <section className="position-chain-section">
      <h3>{t("positions.detail.chainTitle")}</h3>
      <div className="position-chain-summary">
        <div className="position-chain-summary-item">
          <span className="muted">{t("positions.detail.chainStart")}</span>
          <span>{formatUsdRational(chain.chainStartUsd)}</span>
        </div>
        {performance?.hasUsd ? (
          <>
            <div className="position-chain-summary-item">
              <span className="muted">{t("positions.detail.chainFeePct")}</span>
              <span className="performance-positive">{formatSignedPct(performance.feePct)}</span>
            </div>
            <div className="position-chain-summary-item">
              <span className="muted">{t("positions.detail.chainFeeArp")}</span>
              <span>{formatArpLabel(performance.chainFeeApr ?? performance.feeApr)}</span>
            </div>
          </>
        ) : null}
      </div>
      <table className="position-chain-table">
        <thead>
          <tr>
            <th>{t("positions.detail.chainColNft")}</th>
            <th>{t("positions.detail.chainColStart")}</th>
            <th>{t("positions.detail.chainColFees")}</th>
            <th>{t("positions.detail.chainColIl")}</th>
            <th>{t("positions.detail.chainColFeePct")}</th>
            <th>{t("positions.detail.chainColArp")}</th>
          </tr>
        </thead>
        <tbody>
          {chain.segments.map((seg) => (
            <tr key={`${seg.nftTokenId}-${seg.startedAt}`}>
              <td>#{seg.nftTokenId}</td>
              <td>{formatUsdRational(seg.startUsd)}</td>
              <td>{formatUsdRational(seg.feesEarnedUsd)}</td>
              <td>
                {seg.endedAt !== null ? formatSignedPct(seg.ilPctAtClose) : "—"}
              </td>
              <td>
                {seg.feeReturnPct !== null ? formatSignedPct(seg.feeReturnPct) : "—"}
              </td>
              <td>{seg.feeApr !== null ? formatArpLabel(seg.feeApr) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
