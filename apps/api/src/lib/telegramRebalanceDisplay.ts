import { CHAIN_REGISTRY } from "@arus/contracts";
import {
  pctFromUsdDelta,
  subUsd,
  usdRationalToNumber,
  type PositionChainSegment,
  type UsdRational,
} from "@arus/domain";
import { parseChain } from "../services/positionPerformanceService.js";
import type { BotLocale } from "./telegramBotCopy.js";

export type ClosedSegmentDisplay = {
  nftTokenId: string;
  startedAt: string;
  endedAt: string;
  startUsd: UsdRational | null;
  endUsd: UsdRational | null;
  feesEarnedUsd: UsdRational | null;
  valueChangePctAtClose: number | null;
  feeApr: number | null;
};

export function chainDisplayName(chainId: number): string {
  const meta = CHAIN_REGISTRY[String(chainId)];
  if (meta) return `${meta.name} (${chainId})`;
  return `Chain ${chainId}`;
}

export function extractLastClosedSegment(automation: unknown): ClosedSegmentDisplay | null {
  const automationObj =
    automation && typeof automation === "object" ? (automation as Record<string, unknown>) : null;
  if (!automationObj) return null;

  const chain = parseChain(automationObj.positionChain);
  if (!chain) return null;

  let latest: PositionChainSegment | null = null;
  for (const seg of chain.segments) {
    if (!seg.endedAt) continue;
    if (!latest || seg.endedAt.localeCompare(latest.endedAt!) > 0) {
      latest = seg;
    }
  }
  if (!latest?.endedAt) return null;

  return segmentToClosedDisplay(latest);
}

function segmentToClosedDisplay(seg: PositionChainSegment): ClosedSegmentDisplay {
  return {
    nftTokenId: seg.nftTokenId,
    startedAt: seg.startedAt,
    endedAt: seg.endedAt ?? seg.startedAt,
    startUsd: seg.startUsd,
    endUsd: seg.endUsd,
    feesEarnedUsd: seg.feesEarnedUsd,
    valueChangePctAtClose: seg.valueChangePctAtClose,
    feeApr: seg.feeApr,
  };
}

/** Prefer the segment being recovered/rebalanced (may still be open with interim exit metrics). */
export function extractClosedSegmentForNft(
  automation: unknown,
  nftTokenId: string,
): ClosedSegmentDisplay | null {
  const automationObj =
    automation && typeof automation === "object" ? (automation as Record<string, unknown>) : null;
  if (!automationObj) return null;

  const chain = parseChain(automationObj.positionChain);
  if (!chain) return null;

  const seg = chain.segments.find((s) => s.nftTokenId === nftTokenId);
  if (!seg) return null;
  if (seg.endedAt) return segmentToClosedDisplay(seg);
  if (seg.endUsd !== null || seg.valueChangePctAtClose !== null) {
    return segmentToClosedDisplay({ ...seg, endedAt: seg.endedAt ?? new Date().toISOString() });
  }
  return null;
}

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

export function formatShortDate(iso: string | null | undefined, locale: BotLocale): string {
  if (!iso) return "—";
  const d = Date.parse(iso);
  if (Number.isNaN(d)) return iso;
  const dateLocale = locale === "ru" ? "ru-RU" : "en-GB";
  return new Date(d).toLocaleDateString(dateLocale, {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
  });
}

export function formatUsdRationalValue(value: UsdRational | null): string {
  const n = usdRationalToNumber(value);
  if (n === null) return "—";
  return `$${n.toFixed(2)}`;
}

export function segmentValueChangePct(seg: ClosedSegmentDisplay): number | null {
  if (seg.valueChangePctAtClose !== null) return seg.valueChangePctAtClose;
  if (!seg.startUsd || !seg.endUsd) return null;
  return pctFromUsdDelta(subUsd(seg.endUsd, seg.startUsd), seg.startUsd);
}

export function formatClosedSegmentBlock(locale: BotLocale, seg: ClosedSegmentDisplay): string {
  const valueChange = formatSignedPct(segmentValueChangePct(seg));
  const fees = formatUsdRationalValue(seg.feesEarnedUsd);
  const arp = formatArpLabel(seg.feeApr);
  const startDate = formatShortDate(seg.startedAt, locale);
  const endDate = formatShortDate(seg.endedAt, locale);
  const startValue = formatUsdRationalValue(seg.startUsd);
  const endValue = formatUsdRationalValue(seg.endUsd);

  if (locale === "ru") {
    return [
      "",
      `Закрытый сегмент #${seg.nftTokenId}`,
      `Начало: ${startDate} · Конец: ${endDate}`,
      `Старт: ${startValue} · Конец: ${endValue}`,
      `Изменение: ${valueChange} · Комиссии: ${fees} · ${arp}`,
    ].join("\n");
  }

  return [
    "",
    `Closed segment #${seg.nftTokenId}`,
    `Start: ${startDate} · End: ${endDate}`,
    `Start value: ${startValue} · End value: ${endValue}`,
    `Value change: ${valueChange} · Fees: ${fees} · ${arp}`,
  ].join("\n");
}
