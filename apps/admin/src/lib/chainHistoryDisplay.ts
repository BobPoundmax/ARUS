import { parseUsdRational, pctFromUsdDelta, subUsd, usdRationalToNumber } from "@arus/domain";
import type { ChainHistorySegment } from "../types";

export type SegmentPerformance = {
  hasUsd: boolean;
  activeSegmentValueChangePct: number | null;
} | null;

export function formatSignedPct(value: number | null, digits = 1): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value).toFixed(digits);
  if (value < 0) return `-${abs}%`;
  return `+${abs}%`;
}

export function formatArpLabel(value: number | null, digits = 0): string {
  if (value === null || !Number.isFinite(value)) return "ARP —";
  return `ARP ${value.toFixed(digits)}%`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = Date.parse(iso);
  if (Number.isNaN(d)) return iso;
  return new Date(d).toLocaleString();
}

export function formatUsdRational(raw: string | null | undefined): string {
  if (!raw) return "—";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "—";
  }
  const r = parseUsdRational(parsed);
  const n = usdRationalToNumber(r);
  if (n === null) return "—";
  return `$${n.toFixed(2)}`;
}

export function segmentValueChangePct(
  seg: ChainHistorySegment,
  performance: SegmentPerformance,
): number | null {
  if (seg.endedAt !== null) {
    if (seg.valueChangePctAtClose !== null) return seg.valueChangePctAtClose;
    if (!seg.startUsd || !seg.endUsd) return null;
    let startParsed: unknown;
    let endParsed: unknown;
    try {
      startParsed = JSON.parse(seg.startUsd);
      endParsed = JSON.parse(seg.endUsd);
    } catch {
      return null;
    }
    const start = parseUsdRational(startParsed);
    const end = parseUsdRational(endParsed);
    if (start && end) return pctFromUsdDelta(subUsd(end, start), start);
    return null;
  }
  return performance?.activeSegmentValueChangePct ?? null;
}

export function formatPoolFee(fee: number | null): string {
  if (fee === null || !Number.isFinite(fee)) return "—";
  return `${(fee / 10000).toFixed(2)}%`;
}

export function shortenAddress(addr: string | null): string {
  if (!addr) return "—";
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}
