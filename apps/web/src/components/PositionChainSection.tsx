import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { parseUsdRational, pctFromUsdDelta, subUsd, usdRationalToNumber } from "@arus/domain";
import {
  formatArpLabel,
  formatSegmentDate,
  formatSignedPct,
} from "../lib/positionPerformanceDisplay";
import {
  formatSignedPct as formatChainSignedPct,
  isRebalanceCloseReason,
} from "../lib/chainHistoryDisplay";
import type { PositionPerformanceDto } from "../lib/positionPerformanceDisplay";

const CHAIN_COLUMNS_STORAGE_KEY = "arus:positionChainColumns";

export { CHAIN_COLUMNS_STORAGE_KEY };

type ChainColumnKey =
  | "nft"
  | "startDate"
  | "endDate"
  | "startValue"
  | "endValue"
  | "valueChange"
  | "volumePct"
  | "feePct"
  | "netPct"
  | "fees"
  | "arp";

const CHAIN_COLUMN_ORDER: ChainColumnKey[] = [
  "nft",
  "startDate",
  "endDate",
  "startValue",
  "endValue",
  "valueChange",
  "volumePct",
  "feePct",
  "netPct",
  "fees",
  "arp",
];

const DEFAULT_VISIBLE_COLUMNS: Record<ChainColumnKey, boolean> = {
  nft: true,
  startDate: true,
  endDate: true,
  startValue: true,
  endValue: true,
  valueChange: true,
  volumePct: true,
  feePct: true,
  netPct: true,
  fees: true,
  arp: true,
};

type ChainSegment = {
  nftTokenId: string;
  startedAt: string;
  endedAt: string | null;
  startUsd: unknown;
  endUsd: unknown;
  feesEarnedUsd: unknown;
  valueChangePctAtClose: number | null;
  principalChangePctAtClose: number | null;
  feeReturnPct: number | null;
  netBalanceChangePctAtClose: number | null;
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
    segments: (o.segments as Record<string, unknown>[])
      .filter((seg) => typeof seg.hiddenByUserAt !== "string")
      .map((seg) => ({
      nftTokenId: String(seg.nftTokenId ?? ""),
      startedAt: String(seg.startedAt ?? ""),
      endedAt: typeof seg.endedAt === "string" ? seg.endedAt : null,
      startUsd: seg.startUsd,
      endUsd: seg.endUsd,
      feesEarnedUsd: seg.feesEarnedUsd,
      valueChangePctAtClose:
        typeof seg.valueChangePctAtClose === "number" ? seg.valueChangePctAtClose : null,
      principalChangePctAtClose:
        typeof seg.principalChangePctAtClose === "number" ? seg.principalChangePctAtClose : null,
      feeReturnPct: typeof seg.feeReturnPct === "number" ? seg.feeReturnPct : null,
      netBalanceChangePctAtClose:
        typeof seg.netBalanceChangePctAtClose === "number" ? seg.netBalanceChangePctAtClose : null,
      feeApr: typeof seg.feeApr === "number" ? seg.feeApr : null,
      closeReason: typeof seg.closeReason === "string" ? seg.closeReason : null,
    })),
  };
}

function loadVisibleColumns(): Record<ChainColumnKey, boolean> {
  if (typeof window === "undefined") return { ...DEFAULT_VISIBLE_COLUMNS };
  try {
    const raw = window.localStorage.getItem(CHAIN_COLUMNS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_VISIBLE_COLUMNS };
    const parsed = JSON.parse(raw) as Partial<Record<ChainColumnKey, boolean>>;
    return {
      ...DEFAULT_VISIBLE_COLUMNS,
      ...parsed,
      nft: true,
    };
  } catch {
    return { ...DEFAULT_VISIBLE_COLUMNS };
  }
}

function segmentValueChangePct(
  seg: ChainSegment,
  performance: PositionPerformanceDto | null | undefined,
): number | null {
  if (seg.valueChangePctAtClose !== null) return seg.valueChangePctAtClose;
  if (seg.endedAt !== null) {
    const start = parseUsdRational(seg.startUsd);
    const end = parseUsdRational(seg.endUsd);
    if (start && end) return pctFromUsdDelta(subUsd(end, start), start);
    return null;
  }
  return performance?.activeSegmentValueChangePct ?? null;
}

function ChainGearIcon() {
  return (
    <svg
      className="position-chain-columns-icon"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        d="M12 15.5A3.5 3.5 0 0 1 8.5 12 3.5 3.5 0 0 1 12 8.5a3.5 3.5 0 0 1 3.5 3.5 3.5 3.5 0 0 1-3.5 3.5m7.43-2.53c.04-.32.07-.64.07-.97 0-.33-.03-.66-.07-1l2.11-1.63c.19-.15.24-.42.12-.64l-2-3.46c-.12-.22-.39-.31-.61-.22l-2.49 1c-.52-.39-1.06-.73-1.69-.98l-.37-2.65A.506.506 0 0 0 14 2h-4c-.25 0-.46.18-.5.42l-.37 2.65c-.63.25-1.17.59-1.69.98l-2.49-1c-.22-.09-.49 0-.61.22l-2 3.46c-.13.22-.07.49.12.64L4.57 11c-.04.34-.07.67-.07 1 0 .33.03.65.07.97l-2.11 1.66c-.19.15-.25.42-.12.64l2 3.46c.12.22.39.3.61.22l2.49-1.01c.52.4 1.06.74 1.69.99l.37 2.65c.04.24.25.42.5.42h4c.25 0 .46-.18.5-.42l.37-2.65c.63-.26 1.17-.59 1.69-.99l2.49 1.01c.22.08.49 0 .61-.22l2-3.46c.12-.22.07-.49-.12-.64l-2.11-1.66Z"
      />
    </svg>
  );
}

type Props = {
  automation: unknown;
  performance: PositionPerformanceDto | null | undefined;
};

export function PositionChainSection({ automation, performance }: Props) {
  const { t } = useTranslation();
  const chain = parseChain(automation);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState(loadVisibleColumns);
  const columnsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!columnsOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (!columnsRef.current?.contains(event.target as Node)) {
        setColumnsOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [columnsOpen]);

  function toggleColumn(key: ChainColumnKey, checked: boolean) {
    if (key === "nft") return;
    setVisibleColumns((prev) => {
      const next = { ...prev, [key]: checked, nft: true };
      window.localStorage.setItem(CHAIN_COLUMNS_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }

  if (!chain || chain.segments.length === 0) return null;

  const columnLabel: Record<ChainColumnKey, string> = {
    nft: t("positions.detail.chainColNft"),
    startDate: t("positions.detail.chainColStartDate"),
    endDate: t("positions.detail.chainColEndDate"),
    startValue: t("positions.detail.chainColStartValue"),
    endValue: t("positions.detail.chainColEndValue"),
    valueChange: t("positions.detail.chainColValueChange"),
    volumePct: t("positions.detail.chainColVolumePct"),
    feePct: t("positions.detail.chainColFeePct"),
    netPct: t("positions.detail.chainColNetPct"),
    fees: t("positions.detail.chainColFees"),
    arp: t("positions.detail.chainColArp"),
  };

  function renderCell(key: ChainColumnKey, seg: ChainSegment) {
    switch (key) {
      case "nft":
        return `#${seg.nftTokenId}`;
      case "startDate":
        return formatSegmentDate(seg.startedAt);
      case "endDate":
        return seg.endedAt !== null ? formatSegmentDate(seg.endedAt) : "—";
      case "startValue":
        return formatUsdRational(seg.startUsd);
      case "endValue":
        return seg.endUsd != null || seg.endedAt !== null ? formatUsdRational(seg.endUsd) : "—";
      case "valueChange":
        return formatSignedPct(segmentValueChangePct(seg, performance));
      case "volumePct":
        return isRebalanceCloseReason(seg.closeReason)
          ? formatChainSignedPct(seg.principalChangePctAtClose ?? seg.valueChangePctAtClose)
          : "—";
      case "feePct":
        return isRebalanceCloseReason(seg.closeReason)
          ? formatChainSignedPct(seg.feeReturnPct)
          : "—";
      case "netPct":
        return isRebalanceCloseReason(seg.closeReason)
          ? formatChainSignedPct(seg.netBalanceChangePctAtClose)
          : "—";
      case "fees":
        return formatUsdRational(seg.feesEarnedUsd);
      case "arp":
        return seg.feeApr !== null ? formatArpLabel(seg.feeApr) : "—";
      default:
        return "—";
    }
  }

  const visibleColumnKeys = CHAIN_COLUMN_ORDER.filter((key) => visibleColumns[key]);

  function columnCellClass(key: ChainColumnKey): string {
    const classes = [`position-chain-col--${key}`];
    if (key === "nft") classes.push("position-chain-col--sticky");
    return classes.join(" ");
  }

  return (
    <section className="position-chain-section">
      <div className="position-chain-header">
        <h3>{t("positions.detail.chainTitle")}</h3>
        <div className="position-chain-header-actions">
          <Link to="/chain-history" className="muted position-chain-all-link">
            {t("positions.detail.viewAllChains")}
          </Link>
          <div className="position-chain-columns-wrap" ref={columnsRef}>
          <div className={`position-chain-columns-dropdown ${columnsOpen ? "is-open" : ""}`}>
            <button
              type="button"
              className="position-chain-columns-trigger"
              aria-expanded={columnsOpen}
              aria-label={t("positions.detail.chainColumnsSettings")}
              title={t("positions.detail.chainColumnsSettingsHint")}
              onClick={() => setColumnsOpen((open) => !open)}
            >
              <ChainGearIcon />
            </button>
            {columnsOpen ? (
              <div className="position-chain-columns-panel" role="group">
                {CHAIN_COLUMN_ORDER.map((key) => (
                  <label key={key} className="position-chain-columns-checkbox">
                    <input
                      type="checkbox"
                      checked={visibleColumns[key]}
                      disabled={key === "nft"}
                      onChange={(e) => toggleColumn(key, e.target.checked)}
                    />
                    <span>{columnLabel[key]}</span>
                  </label>
                ))}
              </div>
            ) : null}
          </div>
        </div>
        </div>
      </div>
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
      <div
        className="position-chain-table-scroll"
        tabIndex={0}
        aria-label={t("positions.detail.chainTableScrollHint")}
      >
        <table className="position-chain-table">
          <thead>
            <tr>
              {visibleColumnKeys.map((key) => (
                <th key={key} className={columnCellClass(key)}>
                  {columnLabel[key]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {chain.segments.map((seg) => (
              <tr key={`${seg.nftTokenId}-${seg.startedAt}`}>
                {visibleColumnKeys.map((key) => (
                  <td key={key} className={columnCellClass(key)}>
                    {renderCell(key, seg)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="position-chain-table-scroll-hint muted">
        {t("positions.detail.chainTableScrollHint")}
      </p>
    </section>
  );
}
