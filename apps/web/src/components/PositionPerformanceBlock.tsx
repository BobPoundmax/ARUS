import { useTranslation } from "react-i18next";
import type { PositionPerformanceDto } from "../lib/positionPerformanceDisplay";
import {
  formatArpLabel,
  formatChainArpLabel,
  performancePairText,
} from "../lib/positionPerformanceDisplay";

type Props = {
  performance: PositionPerformanceDto | null | undefined;
  autoEnabled: boolean;
};

export function PositionPerformanceBlock({ performance, autoEnabled }: Props) {
  const { t } = useTranslation();
  if (!autoEnabled) return null;

  const { ilText, feeText } = performancePairText(performance);
  const hasUsd = performance?.hasUsd ?? false;
  const ilNegative = hasUsd && performance?.ilPct != null && performance.ilPct < 0;
  const feePositive = hasUsd && performance?.feePct != null && performance.feePct >= 0;
  const chainArp = formatChainArpLabel(performance?.chainFeeApr ?? null);

  return (
    <div className="position-performance" title={t("positions.list.performanceHint")}>
      <div className="position-performance-pair">
        <span
          className={ilNegative ? "performance-negative" : hasUsd ? "performance-neutral" : "muted"}
        >
          {ilText}
        </span>
        <span className="position-performance-sep">/</span>
        <span
          className={feePositive ? "performance-positive" : hasUsd ? "performance-neutral" : "muted"}
        >
          {feeText}
        </span>
      </div>
      <div className="position-performance-arp muted">{formatArpLabel(performance?.feeApr ?? null)}</div>
      {chainArp ? <div className="position-performance-chain-arp muted">{chainArp}</div> : null}
    </div>
  );
}
