import { useAllRegistryTokens, useRegistryNetworks, resolveTokenFromMap } from "../hooks/useRegistry";
import { useWcAutoRebalanceFeatures } from "../hooks/useWcAutoRebalanceFeatures";
import {
  networkNameForChainId,
  networkNamesForChainIds,
} from "../lib/wcAutoRebalanceNetworks";
import { resolveSuggestedAutoRebalanceTicks, computeDistanceInsideToBoundary, clampAutoRebalanceBufferSettings } from "@arus/domain";
import { PositionPriceRangeBar } from "../components/PositionPriceRangeBar";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch, ME_SYNCED_EVENT, notifyMeSynced, readApiErrorBody, SESSION_READY_EVENT } from "../lib/api";
import { PositionPerformanceBlock } from "../components/PositionPerformanceBlock";
import type { PositionPerformanceDto } from "../lib/positionPerformanceDisplay";
import { formatUsdApproxFromAmounts } from "../lib/positionUsd";
import { useTelegram } from "../hooks/useTelegram";
import { settlePlatformFeeAfterTx } from "../lib/platformFeeSettle";
import { syncPositionWithRetry } from "../lib/positionSync";
import { waitForRebalanceJobToSettle } from "../lib/rebalanceStatus";
import { grantDelegationForPosition, revokeDelegationForPosition } from "../lib/delegationGrant";
import { sendWcTransaction } from "../lib/walletconnect";
import {
  getLastMintHashFromAnyInFlight,
  isAnyRebalanceInFlight,
  listInFlightRebalancePositionIds,
} from "../lib/rebalanceSession";

type LastSyncJob = {
  status: string;
  lastError: string | null;
  updatedAt: string;
};

type ApiPosition = {
  id: string;
  chainId: number;
  nftTokenId: string;
  label: string | null;
  status: string;
  automation?: Record<string, unknown> | null;
  lastSyncJob?: LastSyncJob | null;
  performance?: PositionPerformanceDto | null;
  rebalanceInFlight?: boolean;
  recovering?: boolean;
  nftTrackingDrift?: boolean;
  nftTrackingDriftReason?: string | null;
  recoveryActionable?: boolean;
  recoveryLastFailureReason?: string | null;
};

type PositionKind = "active" | "empty" | "closed" | "unsynced";

type OutletContext = { chainId: number };

type PrepareWc = {
  mode: "wc";
  calls: Array<{ chainId: number; to: string; data: string; value: string }>;
};
type PreparePk = { mode: "pk"; operation: "collect" | "close" | "rebalance" | "burn"; chainId: number };
type PrepareRes = PrepareWc | PreparePk;

type DisplayBucket = "inRange" | "outOfRange" | "closed" | "unsynced";

type StatusFilterState = {
  inRange: boolean;
  outOfRange: boolean;
  closed: boolean;
};

type DotStatus = "green" | "orange" | "red";

const REFRESH_MONITOR_TIMEOUT_MS = 12_000;
const REFRESH_MONITOR_INTERVAL_MS = 1_500;
const SYNC_STALE_TTL_MS = 5 * 60 * 1000;
const AUTO_SYNC_COOLDOWN_MS = 30_000;
const AUTO_SYNC_REFRESH_DELAY_MS = 3_000;
const EMPTY_DISCOVER_COOLDOWN_MS = 30_000;
const TG_POSITIONS_BOOTSTRAP_KEY = "arus:tg-positions-bootstrap-v1";

function tgPositionsBootstrapKey(chainId: number): string {
  return `${TG_POSITIONS_BOOTSTRAP_KEY}:${chainId}`;
}

type SyncSnapshot = {
  token0: string | null;
  token1: string | null;
  fee: number | null;
  tickLower: number | null;
  tickUpper: number | null;
  poolTick: number | null;
  liquidity: bigint | null;
  syncedAtMs: number | null;
  amount0: bigint | null;
  amount1: bigint | null;
  tokensOwed0: bigint | null;
  tokensOwed1: bigint | null;
  /** Simulated collect (preferred for UI); absent on old snapshots → use tokensOwed. */
  uncollectedFees0: bigint | null;
  uncollectedFees1: bigint | null;
  sqrtPriceX96: bigint | null;
};

type AutoRebalanceSettings = {
  enabled: boolean;
  bufferTicks: number | null;
  bufferInsideEnabled: boolean;
  ticksBelowPrice: number | null;
  ticksAbovePrice: number | null;
  preMintSwapMode: "heuristic" | "exact";
  reinvest: {
    enabled: boolean;
    thresholdPct: number;
  };
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function asBigInt(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value) && Number.isInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    try {
      return BigInt(value.trim());
    } catch {
      return null;
    }
  }
  return null;
}

function asTimestampMs(value: unknown): number | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function parseSyncSnapshot(automation: unknown): SyncSnapshot {
  const automationObj = asRecord(automation);
  const sync = asRecord(automationObj?.syncSnapshot);
  return {
    token0: asString(sync?.token0),
    token1: asString(sync?.token1),
    fee: asNumber(sync?.fee),
    tickLower: asNumber(sync?.tickLower),
    tickUpper: asNumber(sync?.tickUpper),
    poolTick: asNumber(sync?.poolTick),
    liquidity: asBigInt(sync?.liquidity),
    syncedAtMs: asTimestampMs(sync?.syncedAt),
    amount0: asBigInt(sync?.amount0),
    amount1: asBigInt(sync?.amount1),
    tokensOwed0: asBigInt(sync?.tokensOwed0),
    tokensOwed1: asBigInt(sync?.tokensOwed1),
    uncollectedFees0: asBigInt(sync?.uncollectedFees0),
    uncollectedFees1: asBigInt(sync?.uncollectedFees1),
    sqrtPriceX96: asBigInt(sync?.sqrtPriceX96),
  };
}

function parseAutoRebalanceSettings(automation: unknown): AutoRebalanceSettings {
  const automationObj = asRecord(automation);
  const auto = asRecord(automationObj?.autoRebalance);
  const enabled = typeof auto?.enabled === "boolean" ? auto.enabled : false;
  const rawBuffer = asNumber(auto?.bufferTicks);
  const rawTicksBelow = asNumber(auto?.ticksBelowPrice);
  const rawTicksAbove = asNumber(auto?.ticksAbovePrice);
  const bufferTicks =
    rawBuffer !== null && Number.isFinite(rawBuffer)
      ? Math.max(0, Math.trunc(rawBuffer))
      : null;
  const ticksBelowPrice =
    rawTicksBelow !== null && Number.isFinite(rawTicksBelow)
      ? Math.max(0, Math.trunc(rawTicksBelow))
      : null;
  const ticksAbovePrice =
    rawTicksAbove !== null && Number.isFinite(rawTicksAbove)
      ? Math.max(0, Math.trunc(rawTicksAbove))
      : null;
  const preMintSwapMode =
    auto?.preMintSwapMode === "exact" || auto?.preMintSwapMode === "heuristic"
      ? auto.preMintSwapMode
      : "heuristic";
  const reinvestRaw = asRecord(auto?.reinvest);
  const rawThreshold = asNumber(reinvestRaw?.thresholdPct);
  const thresholdPct =
    rawThreshold !== null && Number.isFinite(rawThreshold)
      ? Math.min(100, Math.max(1, Math.trunc(rawThreshold)))
      : 1;
  return {
    enabled,
    bufferTicks,
    bufferInsideEnabled:
      typeof auto?.bufferInsideEnabled === "boolean" ? auto.bufferInsideEnabled : false,
    ticksBelowPrice,
    ticksAbovePrice,
    preMintSwapMode,
    reinvest: {
      enabled: typeof reinvestRaw?.enabled === "boolean" ? reinvestRaw.enabled : false,
      thresholdPct,
    },
  };
}

type SettingsDraft = {
  bufferTicks: string;
  bufferInsideEnabled: boolean;
  ticksBelowPrice: string;
  ticksAbovePrice: string;
  preMintSwapMode: "heuristic" | "exact";
  reinvestEnabled: boolean;
  reinvestThresholdPct: string;
};

const EMPTY_SETTINGS_DRAFT: SettingsDraft = {
  bufferTicks: "",
  bufferInsideEnabled: false,
  ticksBelowPrice: "",
  ticksAbovePrice: "",
  preMintSwapMode: "heuristic",
  reinvestEnabled: false,
  reinvestThresholdPct: "1",
};

function mergeSettingsDraft(prev: SettingsDraft | undefined, patch: Partial<SettingsDraft>): SettingsDraft {
  const base = prev ?? EMPTY_SETTINGS_DRAFT;
  return { ...base, ...patch };
}

function buildNextAutomation(
  automation: unknown,
  patch: Partial<{
    enabled: boolean;
    bufferTicks: number;
    bufferInsideEnabled: boolean;
    ticksBelowPrice: number;
    ticksAbovePrice: number;
    preMintSwapMode: "heuristic" | "exact";
    reinvestEnabled: boolean;
    reinvestThresholdPct: number;
  }>,
): Record<string, unknown> {
  const automationObj = asRecord(automation) ?? {};
  const prevAuto = asRecord(automationObj.autoRebalance) ?? {};
  const prevReinvest = asRecord(prevAuto.reinvest) ?? {};
  const nextAuto: Record<string, unknown> = { ...prevAuto };
  if (patch.enabled !== undefined) nextAuto.enabled = patch.enabled;
  if (patch.bufferTicks !== undefined) nextAuto.bufferTicks = patch.bufferTicks;
  if (patch.bufferInsideEnabled !== undefined) nextAuto.bufferInsideEnabled = patch.bufferInsideEnabled;
  if (patch.ticksBelowPrice !== undefined) nextAuto.ticksBelowPrice = patch.ticksBelowPrice;
  if (patch.ticksAbovePrice !== undefined) nextAuto.ticksAbovePrice = patch.ticksAbovePrice;
  if (patch.preMintSwapMode !== undefined) nextAuto.preMintSwapMode = patch.preMintSwapMode;
  if (patch.reinvestEnabled !== undefined || patch.reinvestThresholdPct !== undefined) {
    nextAuto.reinvest = {
      ...prevReinvest,
      ...(patch.reinvestEnabled !== undefined ? { enabled: patch.reinvestEnabled } : {}),
      ...(patch.reinvestThresholdPct !== undefined ? { thresholdPct: patch.reinvestThresholdPct } : {}),
    };
  }
  delete nextAuto.bufferInsideTicks;
  return {
    ...automationObj,
    autoRebalance: nextAuto,
  };
}

function formatFeePercent(fee: number): string {
  const percent = fee / 10_000;
  return `${percent.toFixed(4).replace(/\.?0+$/, "")}%`;
}

type ResolvedToken = {
  symbol: string | null;
  decimals: number | null;
};

function resolveToken(
  tokenMapByChain: Record<number, import("../hooks/useRegistry").RegistryToken[]> | undefined,
  chainId: number,
  address: string | null,
): ResolvedToken {
  const r = resolveTokenFromMap(tokenMapByChain, chainId, address);
  return { symbol: r.symbol, decimals: r.decimals };
}

/** Truncate toward zero so at most `humanPlaces` digits appear after the decimal point. */
function truncateToHumanDecimalPlaces(value: bigint, tokenDecimals: number, humanPlaces: number): bigint {
  if (humanPlaces <= 0) return value;
  if (tokenDecimals <= humanPlaces) return value;
  const quantum = 10n ** BigInt(tokenDecimals - humanPlaces);
  return (value / quantum) * quantum;
}

const POSITION_LIST_HUMAN_DECIMALS = 6;

/** Same rules for Position and fees: truncate then always show exactly `humanPlaces` digits after `.`. */
function formatAmountHumanFixed(value: bigint, tokenDecimals: number, humanPlaces: number): string {
  const t = truncateToHumanDecimalPlaces(value, tokenDecimals, humanPlaces);
  const base = 10n ** BigInt(tokenDecimals);
  const whole = t / base;
  const remainder = t % base;
  const frac = remainder.toString().padStart(tokenDecimals, "0").slice(0, humanPlaces).padEnd(humanPlaces, "0");
  return humanPlaces > 0 ? `${whole.toString()}.${frac}` : whole.toString();
}

function deriveDotStatus(
  sync: SyncSnapshot,
  auto: AutoRebalanceSettings,
  automationRaw: unknown,
): DotStatus {
  if (sync.poolTick === null || sync.tickLower === null || sync.tickUpper === null) return "red";
  const inRange =
    sync.poolTick >= sync.tickLower && sync.poolTick <= sync.tickUpper;
  const suggested = resolveSuggestedAutoRebalanceTicks(automationRaw);
  if (inRange) {
    if (auto.enabled && auto.bufferInsideEnabled) {
      const insideBuffer = auto.bufferTicks ?? suggested.bufferTicks;
      if (insideBuffer > 0) {
        const distanceInside = computeDistanceInsideToBoundary(sync);
        if (distanceInside !== null && distanceInside <= insideBuffer) return "orange";
      }
    }
    return "green";
  }

  if (!auto.enabled) return "red";

  if (auto.bufferInsideEnabled) return "red";

  const buffer = auto.bufferTicks ?? suggested.bufferTicks;
  const distanceToRange =
    sync.poolTick < sync.tickLower
      ? sync.tickLower - sync.poolTick
      : sync.poolTick - sync.tickUpper;
  return distanceToRange <= buffer ? "orange" : "red";
}

function isClosedStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return normalized === "closed" || normalized === "archived" || normalized === "inactive";
}

function hasPoolLiquidity(position: ApiPosition): boolean {
  const sync = parseSyncSnapshot(position.automation);
  return sync.liquidity !== null && sync.liquidity > 0n;
}

function isOpenInPool(
  position: ApiPosition,
  opts?: { minSyncedAtMs?: number },
): boolean {
  const sync = parseSyncSnapshot(position.automation);
  if (sync.liquidity === null || sync.liquidity <= 0n) return false;
  if (sync.syncedAtMs === null) return false;
  if (opts?.minSyncedAtMs !== undefined && sync.syncedAtMs < opts.minSyncedAtMs) return false;
  if (isClosedStatus(position.status) && !hasPoolLiquidity(position)) return false;
  return true;
}

/**
 * Classify a position for Uniswap-parity listing: show every NPM NFT owned by the
 * executor on the selected chain, and label what it actually is on-chain.
 */
function derivePositionKind(position: ApiPosition): PositionKind {
  const sync = parseSyncSnapshot(position.automation);
  if (hasPoolLiquidity(position)) return "active";
  if (isClosedStatus(position.status)) return "closed";
  if (sync.syncedAtMs === null) return "unsynced";
  if (sync.liquidity === null || sync.liquidity <= 0n) return "empty";
  return "active";
}

function deriveDisplayBucket(position: ApiPosition): DisplayBucket {
  const kind = derivePositionKind(position);
  if (kind === "empty" || kind === "closed") return "closed";
  if (kind === "unsynced") return "unsynced";
  const sync = parseSyncSnapshot(position.automation);
  const auto = parseAutoRebalanceSettings(position.automation);
  return deriveDotStatus(sync, auto, position.automation) === "green" ? "inRange" : "outOfRange";
}

function rowMatchesStatusFilter(bucket: DisplayBucket, filter: StatusFilterState): boolean {
  if (bucket === "closed") return filter.closed;
  if (bucket === "unsynced") return filter.inRange || filter.outOfRange;
  if (bucket === "inRange") return filter.inRange;
  return filter.outOfRange;
}

function sortKeyForPosition(p: ApiPosition): number {
  const kind = derivePositionKind(p);
  if (kind === "unsynced") return 0;
  const bucket = deriveDisplayBucket(p);
  if (bucket === "inRange") return 1;
  if (bucket === "outOfRange") return 2;
  if (bucket === "closed") return 3;
  return 4;
}

function comparePositionsStable(a: ApiPosition, b: ApiPosition): number {
  const arA = parseAutoRebalanceSettings(a.automation).enabled ? 0 : 1;
  const arB = parseAutoRebalanceSettings(b.automation).enabled ? 0 : 1;
  if (arA !== arB) return arA - arB;
  const ka = sortKeyForPosition(a);
  const kb = sortKeyForPosition(b);
  if (ka !== kb) return ka - kb;
  try {
    const da = BigInt(a.nftTokenId);
    const db = BigInt(b.nftTokenId);
    return da < db ? -1 : da > db ? 1 : 0;
  } catch {
    return 0;
  }
}

function isClosedStyleRow(position: ApiPosition): boolean {
  const kind = derivePositionKind(position);
  return kind === "empty" || kind === "closed";
}

function snapshotOwed0(sync: SyncSnapshot): bigint {
  return sync.tokensOwed0 ?? 0n;
}

function snapshotOwed1(sync: SyncSnapshot): bigint {
  return sync.tokensOwed1 ?? 0n;
}

function snapshotFeeOrOwed0(sync: SyncSnapshot): bigint {
  return sync.uncollectedFees0 ?? sync.tokensOwed0 ?? 0n;
}

function snapshotFeeOrOwed1(sync: SyncSnapshot): bigint {
  return sync.uncollectedFees1 ?? sync.tokensOwed1 ?? 0n;
}

function isStalePosition(position: ApiPosition, nowMs: number): boolean {
  const sync = parseSyncSnapshot(position.automation);
  if (isClosedStatus(position.status)) {
    if (!hasPoolLiquidity(position)) return false;
    if (sync.syncedAtMs === null) return true;
    return nowMs - sync.syncedAtMs > SYNC_STALE_TTL_MS;
  }
  if (sync.syncedAtMs === null) return true;
  return nowMs - sync.syncedAtMs > SYNC_STALE_TTL_MS;
}

/**
 * Show the last sync job's error only if it is newer than the last successful snapshot,
 * otherwise a fresh successful sync has already superseded it.
 */
function shouldShowSyncError(position: ApiPosition): boolean {
  const job = position.lastSyncJob ?? null;
  if (!job || job.status !== "failed") return false;
  const sync = parseSyncSnapshot(position.automation);
  const jobAtMs = Date.parse(job.updatedAt);
  if (Number.isNaN(jobAtMs)) return false;
  if (sync.syncedAtMs === null) return true;
  return jobAtMs > sync.syncedAtMs;
}

function countFreshSyncedPositions(
  list: ApiPosition[],
  queuedIds: ReadonlySet<string>,
  minSyncedAtMs: number,
): number {
  let count = 0;
  for (const position of list) {
    if (!queuedIds.has(position.id)) continue;
    const sync = parseSyncSnapshot(position.automation);
    if (sync.syncedAtMs !== null && sync.syncedAtMs >= minSyncedAtMs) {
      count += 1;
    }
  }
  return count;
}

type PositionsRefreshPipelineArgs = {
  chainId: number;
  silent: boolean;
  fetchPositions: () => Promise<ApiPosition[]>;
  queueSyncForSelectedNetwork: (list: ApiPosition[]) => Promise<string[]>;
  setPositions: (list: ApiPosition[]) => void;
  setListMessage: (msg: string | null) => void;
  t: (key: string, options?: Record<string, string | number>) => string;
  bumpAutoSyncCooldown?: () => void;
};

async function runPositionsRefreshPipeline(args: PositionsRefreshPipelineArgs): Promise<boolean> {
  const {
    chainId,
    silent,
    fetchPositions,
    queueSyncForSelectedNetwork,
    setPositions,
    setListMessage,
    t,
    bumpAutoSyncCooldown,
  } = args;
  try {
    const meRes = await apiFetch("/me");
    if (!meRes.ok) {
      setListMessage(`${t("positions.list.refreshFailed")}: ${await readApiErrorBody(meRes)}`);
      return false;
    }

    const me = (await meRes.json()) as { wallet?: { executorAddress?: string } | null };
    const executorAddress = me.wallet?.executorAddress;
    if (!executorAddress) {
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1fb403" },
        body: JSON.stringify({
          sessionId: "1fb403",
          runId: "post-fix",
          hypothesisId: "E",
          location: "PositionsListPage.tsx:runPositionsRefreshPipeline",
          message: "discover skipped: no executor wallet",
          data: { chainId },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      setListMessage(t("positions.list.refreshNoWallet"));
      return false;
    }

    const lastMintTxHash = getLastMintHashFromAnyInFlight();
    const discoverRes = await apiFetch("/positions/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId,
        address: executorAddress,
        ...(lastMintTxHash ? { lastMintTxHash } : {}),
      }),
    });
    if (!discoverRes.ok) {
      const discoverError = await readApiErrorBody(discoverRes);
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1fb403" },
        body: JSON.stringify({
          sessionId: "1fb403",
          runId: "post-fix",
          hypothesisId: "A,E",
          location: "PositionsListPage.tsx:runPositionsRefreshPipeline",
          message: "discover request failed",
          data: { chainId, executorAddress, status: discoverRes.status, discoverError },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      setListMessage(`${t("positions.list.refreshFailed")}: ${discoverError}`);
      return false;
    }
    const discover = (await discoverRes.json()) as {
      positionsFound?: number;
      positionsInserted?: number;
      positionsReopened?: number;
      nftTokenIds?: string[];
      discoverTrace?: Array<{
        nftTokenId: string;
        action: string;
        dbStatus: string | null;
        onchainLiquidity: string;
        reason?: string;
      }>;
    };

    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1fb403" },
      body: JSON.stringify({
        sessionId: "1fb403",
        runId: "pre-fix",
        hypothesisId: "A,E",
        location: "PositionsListPage.tsx:runPositionsRefreshPipeline",
        message: "discover response",
        data: {
          chainId,
          executorAddress,
          discover,
          discoverTrace: discover.discoverTrace ?? [],
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion

    const refreshStartedAtMs = Date.now();
    const latestPositions = await fetchPositions();
    setPositions(latestPositions);

    const selected = latestPositions.filter((position) => position.chainId === chainId);
    bumpAutoSyncCooldown?.();
    const queuedIds = await queueSyncForSelectedNetwork(latestPositions);
    const queuedIdSet = new Set(queuedIds);
    const queued = queuedIds.length;
    const failed = Math.max(0, selected.length - queued);

    let monitoredPositions = latestPositions;
    let synced =
      queued > 0 ? countFreshSyncedPositions(monitoredPositions, queuedIdSet, refreshStartedAtMs) : 0;

    if (queued > 0) {
      if (!silent) {
        setListMessage(t("positions.list.monitoringSync", { synced, total: queued }));
      }
      const deadline = Date.now() + REFRESH_MONITOR_TIMEOUT_MS;
      while (Date.now() < deadline && synced < queued) {
        await wait(REFRESH_MONITOR_INTERVAL_MS);
        try {
          const polled = await fetchPositions();
          monitoredPositions = polled;
          setPositions(polled);
          synced = countFreshSyncedPositions(polled, queuedIdSet, refreshStartedAtMs);
          if (!silent) {
            setListMessage(t("positions.list.monitoringSync", { synced, total: queued }));
          }
        } catch {
          break;
        }
      }
    }

    const active = monitoredPositions.filter(
      (position) =>
        position.chainId === chainId && isOpenInPool(position, { minSyncedAtMs: refreshStartedAtMs }),
    ).length;

    if (!silent) {
      if (queued > 0 && synced < queued) {
        setListMessage(
          t("positions.list.refreshPartial", {
            found: Number(discover.positionsFound ?? 0),
            inserted: Number(discover.positionsInserted ?? 0),
            reopened: Number(discover.positionsReopened ?? 0),
            queued,
            synced,
            active,
            failed,
          }),
        );
      } else {
        setListMessage(
          t("positions.list.refreshResult", {
            found: Number(discover.positionsFound ?? 0),
            inserted: Number(discover.positionsInserted ?? 0),
            reopened: Number(discover.positionsReopened ?? 0),
            queued,
            synced,
            active,
            failed,
          }),
        );
      }
    }

    return true;
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : t("errors.generic");
    setListMessage(`${t("positions.list.refreshFailed")}: ${message}`);
    return false;
  }
}

export function PositionsListPage() {
  const { data: tokenMapByChain } = useAllRegistryTokens();
  const { data: registryNetworks } = useRegistryNetworks();
  const { t, i18n } = useTranslation();
  const { initData } = useTelegram();
  const { chainId } = useOutletContext<OutletContext>();
  const navigate = useNavigate();
  const [positions, setPositions] = useState<ApiPosition[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [listMessage, setListMessage] = useState<string | null>(null);
  const [rowBusy, setRowBusy] = useState<Record<string, boolean>>({});
  const [rowMessages, setRowMessages] = useState<Record<string, string | null>>({});
  const [settingsOpenId, setSettingsOpenId] = useState<string | null>(null);
  const [settingsDraftById, setSettingsDraftById] = useState<Record<string, SettingsDraft>>({});
  const [statusFilter, setStatusFilter] = useState<StatusFilterState>({
    inRange: true,
    outOfRange: true,
    closed: false,
  });
  const [statusFilterOpen, setStatusFilterOpen] = useState(false);
  const statusFilterRef = useRef<HTMLDivElement | null>(null);
  const [expandedClosedIds, setExpandedClosedIds] = useState<Record<string, boolean>>({});
  const [priceQuoteInvertedById, setPriceQuoteInvertedById] = useState<Record<string, boolean>>({});
  const { walletMode, wcAutoRebalanceChainIds, isWcAutoRebalanceAvailable } =
    useWcAutoRebalanceFeatures();
  const autoSyncStateRef = useRef<{ chainId: number | null; at: number }>({
    chainId: null,
    at: 0,
  });
  const tgBootstrapStartedRef = useRef<Record<number, boolean>>({});
  const discoverCooldownRef = useRef<{ chainId: number; at: number } | null>(null);

  const fetchPositions = useCallback(async (): Promise<ApiPosition[]> => {
    const params = new URLSearchParams({ chainId: String(chainId) });
    const res = await apiFetch(`/positions?${params.toString()}`);
    if (!res.ok) {
      throw new Error(await readApiErrorBody(res));
    }
    const data = (await res.json()) as { positions?: ApiPosition[] };
    return Array.isArray(data.positions) ? data.positions : [];
  }, [chainId]);

  const getAutoRebalancePatchErrorMessage = useCallback(
    (error: unknown) => {
      const msg = error instanceof Error ? error.message : "";
      if (msg === "insufficient_credit_for_rebalance") {
        return t("positions.list.autoRebalanceInsufficientCredit");
      }
      if (msg === "insufficient_credit_for_gas") {
        return t("billing.insufficientCreditForGas");
      }
      if (msg === "auto_rebalance_requires_pk_wallet" || msg === "auto_rebalance_requires_delegation_or_pk") {
        return t("positions.list.autoRebalanceDelegationRequired");
      }
      if (msg === "delegation_not_deployed_on_chain") {
        return t("positions.list.autoRebalanceDelegateNotDeployed");
      }
      if (msg === "delegation_caps_unavailable" || msg === "delegation_grants_missing") {
        return t("positions.list.autoRebalanceDelegationGrantsFailed");
      }
      if (msg === "wc_auto_rebalance_unavailable") {
        return t("positions.list.autoRebalanceWcDevelopment");
      }
      if (msg === "auto_rebalance_slot_limit") {
        return t("positions.list.autoRebalanceSlotLimit");
      }
      if (msg === "reinvest_requires_auto_rebalance") {
        return t("positions.list.reinvestRequiresAutoRebalance");
      }
      if (msg === "reinvest_pk_only") {
        return t("positions.list.reinvestPkOnly");
      }
      if (msg === "collect_blocked_reinvest_enabled") {
        return t("positions.list.collectBlockedReinvest");
      }
      return msg || t("errors.generic");
    },
    [t],
  );

  const wcChainBlockedForView =
    walletMode === "wc" && !isWcAutoRebalanceAvailable(chainId);
  const supportedNetworkNames = useMemo(
    () => networkNamesForChainIds(wcAutoRebalanceChainIds, registryNetworks),
    [wcAutoRebalanceChainIds, registryNetworks],
  );
  const currentNetworkName = useMemo(
    () => networkNameForChainId(chainId, registryNetworks),
    [chainId, registryNetworks],
  );

  const reloadList = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await fetchPositions();
      // #region agent log
      fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1fb403" },
        body: JSON.stringify({
          sessionId: "1fb403",
          runId: "pre-fix",
          hypothesisId: "D",
          location: "PositionsListPage.tsx:reloadList",
          message: "fetched positions from API",
          data: {
            chainId,
            apiCount: list.length,
            positions: list.map((p) => ({
              id: p.id,
              status: p.status,
              nftTokenId: p.nftTokenId,
              liquidity: parseSyncSnapshot(p.automation).liquidity?.toString() ?? null,
            })),
          },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      setPositions(list);
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : t("errors.generic");
      setLoadError(message);
      setPositions([]);
    } finally {
      setLoading(false);
    }
  }, [fetchPositions, t]);

  useEffect(() => {
    void reloadList();
  }, [reloadList]);

  useEffect(() => {
    const handler = () => {
      void reloadList();
    };
    window.addEventListener(SESSION_READY_EVENT, handler);
    return () => window.removeEventListener(SESSION_READY_EVENT, handler);
  }, [reloadList]);

  useEffect(() => {
    const handler = () => {
      if (isAnyRebalanceInFlight()) return;
      void reloadList();
    };
    window.addEventListener(ME_SYNCED_EVENT, handler);
    return () => window.removeEventListener(ME_SYNCED_EVENT, handler);
  }, [reloadList]);

  const chainPositions = useMemo(
    () => positions.filter((position) => position.chainId === chainId),
    [positions, chainId],
  );

  const hasRecoveringOrphanOnChain = useMemo(
    () => chainPositions.some((p) => p.recovering),
    [chainPositions],
  );

  const visiblePositions = useMemo(() => {
    const source = chainPositions.filter((p) => {
      if (hasPoolLiquidity(p)) return true;
      if (p.status.trim().toLowerCase() === "active") return true;
      if (isClosedStatus(p.status)) return true;
      const kind = derivePositionKind(p);
      if (kind === "empty" || kind === "unsynced") return true;
      return p.recovering || rowMatchesStatusFilter(deriveDisplayBucket(p), statusFilter);
    });
    const sorted = [...source].sort(comparePositionsStable);
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1fb403" },
      body: JSON.stringify({
        sessionId: "1fb403",
        runId: "pre-fix",
        hypothesisId: "D",
        location: "PositionsListPage.tsx:visiblePositions",
        message: "UI visibility filter",
        data: {
          chainId,
          chainCount: chainPositions.length,
          visibleCount: sorted.length,
          statusFilter,
          hidden: chainPositions
            .filter((p) => !source.includes(p))
            .map((p) => ({
              id: p.id,
              status: p.status,
              bucket: deriveDisplayBucket(p),
              kind: derivePositionKind(p),
            })),
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
    return sorted;
  }, [chainPositions, statusFilter, chainId]);

  useEffect(() => {
    if (!statusFilterOpen) return;
    function handlePointerDown(event: MouseEvent) {
      const el = statusFilterRef.current;
      if (el && !el.contains(event.target as Node)) {
        setStatusFilterOpen(false);
      }
    }
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [statusFilterOpen]);

  // Auto-sync stale rows for the selected chain so the list converges to the
  // Uniswap-side truth without forcing the user to click Refresh.
  useEffect(() => {
    if (loading) return;
    const now = Date.now();
    const prev = autoSyncStateRef.current;
    if (prev.chainId === chainId && now - prev.at < AUTO_SYNC_COOLDOWN_MS) return;
    const staleRows = chainPositions.filter((p) => {
      if (p.rebalanceInFlight) return false;
      if (listInFlightRebalancePositionIds().includes(p.id)) return false;
      return isStalePosition(p, now);
    });
    if (staleRows.length === 0) return;
    autoSyncStateRef.current = { chainId, at: now };
    let cancelled = false;
    void (async () => {
      await Promise.all(
        staleRows.map(async (row) => {
          try {
            await apiFetch(`/positions/${row.id}/sync`, { method: "POST" });
          } catch {
            // Surfaced later via lastSyncJob once the worker processes it.
          }
        }),
      );
      setTimeout(() => {
        if (cancelled) return;
        void fetchPositions()
          .then((list) => {
            if (!cancelled) setPositions(list);
          })
          .catch(() => undefined);
      }, AUTO_SYNC_REFRESH_DELAY_MS);
    })();
    return () => {
      cancelled = true;
    };
  }, [chainId, loading, chainPositions, fetchPositions]);

  const queueSyncForSelectedNetwork = useCallback(async (list: ApiPosition[]): Promise<string[]> => {
    const inFlightIds = new Set(listInFlightRebalancePositionIds());
    const selected = list.filter(
      (position) =>
        position.chainId === chainId &&
        !position.rebalanceInFlight &&
        !inFlightIds.has(position.id),
    );
    if (selected.length === 0) return [];
    const outcomes = await Promise.all(
      selected.map(async (position) => {
        try {
          const syncRes = await apiFetch(`/positions/${position.id}/sync`, { method: "POST" });
          return syncRes.ok ? position.id : null;
        } catch {
          return null;
        }
      }),
    );
    return outcomes.filter((id): id is string => Boolean(id));
  }, [chainId]);

  const refreshBlocked =
    isAnyRebalanceInFlight() || positions.some((p) => p.chainId === chainId && p.rebalanceInFlight);

  const refreshSelectedNetwork = useCallback(async () => {
    if (refreshBlocked) {
      setListMessage(t("positions.list.refreshBlockedRebalance"));
      return;
    }
    setRefreshing(true);
    setListMessage(null);
    try {
      await runPositionsRefreshPipeline({
        chainId,
        silent: false,
        fetchPositions,
        queueSyncForSelectedNetwork,
        setPositions,
        setListMessage,
        t,
        bumpAutoSyncCooldown: () => {
          autoSyncStateRef.current = { chainId, at: Date.now() };
        },
      });
    } finally {
      setRefreshing(false);
    }
  }, [chainId, fetchPositions, queueSyncForSelectedNetwork, t, refreshBlocked]);

  useEffect(() => {
    if (loading || loadError) return;
    if (typeof sessionStorage === "undefined") return;
    if (!initData || initData.length === 0) return;
    if (tgBootstrapStartedRef.current[chainId]) return;
    const bootstrapKey = tgPositionsBootstrapKey(chainId);
    if (sessionStorage.getItem(bootstrapKey) === "1") {
      tgBootstrapStartedRef.current[chainId] = true;
      return;
    }
    tgBootstrapStartedRef.current[chainId] = true;
    sessionStorage.setItem(bootstrapKey, "1");
    void runPositionsRefreshPipeline({
      chainId,
      silent: true,
      fetchPositions,
      queueSyncForSelectedNetwork,
      setPositions,
      setListMessage,
      t,
      bumpAutoSyncCooldown: () => {
        autoSyncStateRef.current = { chainId, at: Date.now() };
      },
    });
  }, [loading, loadError, chainId, initData, fetchPositions, queueSyncForSelectedNetwork, t]);

  // Reconcile executor-owned NPM positions on every chain visit (Uniswap parity).
  useEffect(() => {
    if (loading || loadError || refreshing) return;
    if (refreshBlocked) return;
    const now = Date.now();
    const prev = discoverCooldownRef.current;
    if (prev?.chainId === chainId && now - prev.at < EMPTY_DISCOVER_COOLDOWN_MS) return;
    discoverCooldownRef.current = { chainId, at: now };
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "1fb403" },
      body: JSON.stringify({
        sessionId: "1fb403",
        runId: "post-fix",
        hypothesisId: "A,E",
        location: "PositionsListPage.tsx:chainDiscover",
        message: "auto discover on chain visit",
        data: { chainId },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
    void runPositionsRefreshPipeline({
      chainId,
      silent: true,
      fetchPositions,
      queueSyncForSelectedNetwork,
      setPositions,
      setListMessage,
      t,
      bumpAutoSyncCooldown: () => {
        autoSyncStateRef.current = { chainId, at: Date.now() };
      },
    });
  }, [
    loading,
    loadError,
    refreshing,
    chainId,
    refreshBlocked,
    fetchPositions,
    queueSyncForSelectedNetwork,
    t,
  ]);

  const runPrepareSingleTx = useCallback(
    async (position: ApiPosition, operation: "collect" | "burn" | "close") => {
      const positionId = position.id;
      setRowBusy((prev) => ({ ...prev, [positionId]: true }));
      setRowMessages((prev) => ({ ...prev, [positionId]: null }));
      const afterTxSuccess = async (presumeMined: boolean, txLine: string) => {
        setRowMessages((prev) => ({ ...prev, [positionId]: txLine }));
        const syncResult = await syncPositionWithRetry(positionId, { presumeMined });
        try {
          setPositions(await fetchPositions());
        } catch {
          /* keep existing list */
        }
        if (!syncResult.ok) {
          setRowMessages((prev) => ({
            ...prev,
            [positionId]: `${txLine} — ${t("positions.detail.syncAfterTxFailed")}`,
          }));
        }
      };
      try {
        const prep = await apiFetch(`/positions/${positionId}/prepare`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ operation }),
        });
        if (!prep.ok) {
          const prepErr = await readApiErrorBody(prep);
          setRowMessages((prev) => ({ ...prev, [positionId]: prepErr }));
          return;
        }
        const plan = (await prep.json()) as PrepareRes;
        if (plan.mode === "wc") {
          if (plan.calls.length === 0) {
            setRowMessages((prev) => ({ ...prev, [positionId]: t("positions.detail.actionError") }));
            return;
          }
          const txHashes: string[] = [];
          for (const call of plan.calls) {
            const txHash = await sendWcTransaction(call);
            txHashes.push(txHash);
            await apiFetch("/tx/notify", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ txHash, chainId: call.chainId }),
            });
          }
          const lastHash = txHashes[txHashes.length - 1] ?? "unknown";
          const feeOp = operation === "close" ? "close" : "collect";
          const settled = await settlePlatformFeeAfterTx(positionId, feeOp, lastHash);
          if (!settled.ok) {
            setRowMessages((prev) => ({
              ...prev,
              [positionId]:
                settled.error === "insufficient_credit_for_rebalance"
                  ? t("billing.insufficientCreditRebalance")
                  : t("billing.settleFailed"),
            }));
            return;
          }
          window.dispatchEvent(new Event(ME_SYNCED_EVENT));
          await afterTxSuccess(operation === "burn", `${t("positions.detail.txSent")}: ${lastHash}`);
          return;
        }
        const exec = await apiFetch(`/positions/${positionId}/execute`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ operation }),
        });
        if (!exec.ok) {
          const execErr = await readApiErrorBody(exec);
          setRowMessages((prev) => ({ ...prev, [positionId]: execErr }));
          return;
        }
        const out = (await exec.json()) as { txHash?: string; txHashes?: string[] };
        const lastHash =
          Array.isArray(out.txHashes) && out.txHashes.length > 0
            ? out.txHashes[out.txHashes.length - 1]
            : out.txHash ?? "unknown";
        await afterTxSuccess(
          operation === "burn" || operation === "close",
          `${t("positions.detail.txSent")}: ${lastHash}`,
        );
      } catch (error) {
        const message = error instanceof Error && error.message ? error.message : t("errors.generic");
        setRowMessages((prev) => ({ ...prev, [positionId]: message }));
      } finally {
        setRowBusy((prev) => ({ ...prev, [positionId]: false }));
      }
    },
    [fetchPositions, t],
  );

  function toggleClosedRowExpanded(positionId: string) {
    setExpandedClosedIds((prev) => ({ ...prev, [positionId]: !prev[positionId] }));
  }

  const persistAutoRebalance = useCallback(
    async (
      position: ApiPosition,
      patch: Partial<{
        enabled: boolean;
        bufferTicks: number;
        bufferInsideEnabled: boolean;
        ticksBelowPrice: number;
        ticksAbovePrice: number;
        preMintSwapMode: "heuristic" | "exact";
        reinvestEnabled: boolean;
        reinvestThresholdPct: number;
      }>,
    ): Promise<void> => {
      const nextAutomation = buildNextAutomation(position.automation, patch);
      const res = await apiFetch(`/positions/${position.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ automation: nextAutomation }),
      });
      if (!res.ok) {
        throw new Error(await readApiErrorBody(res));
      }
      const body = (await res.json()) as {
        position?: ApiPosition | null;
      };
      setPositions((prev) =>
        prev.map((item) =>
          item.id === position.id
            ? {
                ...item,
                automation: body.position?.automation ?? nextAutomation,
                performance: body.position?.performance ?? item.performance,
              }
            : item,
        ),
      );
    },
    [],
  );

  async function toggleAutoRebalance(position: ApiPosition) {
    const positionId = position.id;
    setRowBusy((prev) => ({ ...prev, [positionId]: true }));
    setRowMessages((prev) => ({ ...prev, [positionId]: null }));
    try {
      const auto = parseAutoRebalanceSettings(position.automation);
      const suggested = resolveSuggestedAutoRebalanceTicks(position.automation);
      const nextEnabled = !auto.enabled;

      if (nextEnabled && walletMode === "wc") {
        if (!isWcAutoRebalanceAvailable(position.chainId)) {
          setRowMessages((prev) => ({
            ...prev,
            [positionId]: t("positions.list.autoRebalanceWcDevelopment"),
          }));
          return;
        }
        const ok = window.confirm(t("positions.list.autoRebalanceDelegationConfirm"));
        if (!ok) return;
        setRowMessages((prev) => ({
          ...prev,
          [positionId]: t("positions.list.autoRebalanceDelegationSigning"),
        }));
        await grantDelegationForPosition(positionId);
      }

      await persistAutoRebalance(position, {
        enabled: nextEnabled,
        bufferTicks: auto.bufferTicks ?? suggested.bufferTicks,
        ticksBelowPrice: auto.ticksBelowPrice ?? suggested.ticksBelowPrice,
        ticksAbovePrice: auto.ticksAbovePrice ?? suggested.ticksAbovePrice,
        preMintSwapMode: auto.preMintSwapMode,
        // Reinvest depends on auto-rebalance; clear it when disabling so the PATCH isn't rejected.
        ...(nextEnabled ? {} : { reinvestEnabled: false }),
      });

      if (!nextEnabled && walletMode === "wc") {
        await revokeDelegationForPosition(positionId);
      }

      setRowMessages((prev) => ({
        ...prev,
        [positionId]: nextEnabled
          ? t("positions.list.autoEnabled")
          : t("positions.list.autoDisabled"),
      }));
      notifyMeSynced();
    } catch (error) {
      const msg = error instanceof Error ? error.message : "";
      if (msg === "auto_rebalance_slot_limit") {
        navigate("/billing");
      }
      setRowMessages((prev) => ({ ...prev, [positionId]: getAutoRebalancePatchErrorMessage(error) }));
    } finally {
      setRowBusy((prev) => ({ ...prev, [positionId]: false }));
    }
  }

  async function toggleRecovery(position: ApiPosition) {
    const positionId = position.id;
    const turningOff = position.recovering === true;
    setRowBusy((prev) => ({ ...prev, [positionId]: true }));
    setRowMessages((prev) => ({ ...prev, [positionId]: null }));
    try {
      const endpoint = turningOff ? "stop-recovery" : "retry-recovery";
      const res = await apiFetch(`/positions/${positionId}/${endpoint}`, { method: "POST" });
      if (!res.ok) throw new Error(await readApiErrorBody(res));
      setRowMessages((prev) => ({
        ...prev,
        [positionId]: turningOff
          ? t("positions.list.stopRecoveryDone")
          : t("positions.list.retryRecoveryDone"),
      }));
      if (!turningOff) {
        // Starting recovery enqueues a worker job; keep the row busy until it settles on-chain.
        const settled = await waitForRebalanceJobToSettle(positionId);
        if (settled?.job?.status === "failed" || settled?.job?.status === "dead") {
          setRowMessages((prev) => ({
            ...prev,
            [positionId]: settled.job?.lastError ?? t("positions.detail.actionError"),
          }));
        }
      }
      await fetchPositions();
      notifyMeSynced();
    } catch (error) {
      const msg = error instanceof Error ? error.message : "";
      if (!turningOff && msg === "auto_rebalance_slot_limit") {
        navigate("/billing");
      }
      setRowMessages((prev) => ({ ...prev, [positionId]: msg || String(error) }));
    } finally {
      setRowBusy((prev) => ({ ...prev, [positionId]: false }));
    }
  }

  async function runArchivePosition(position: ApiPosition) {
    const positionId = position.id;
    if (!window.confirm(t("positions.list.deletePositionConfirm"))) return;
    setRowBusy((prev) => ({ ...prev, [positionId]: true }));
    setRowMessages((prev) => ({ ...prev, [positionId]: null }));
    try {
      const res = await apiFetch(`/positions/${positionId}/archive`, { method: "POST" });
      if (!res.ok) throw new Error(await readApiErrorBody(res));
      setPositions((prev) => prev.filter((item) => item.id !== positionId));
      notifyMeSynced();
    } catch (error) {
      setRowMessages((prev) => ({
        ...prev,
        [positionId]: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      setRowBusy((prev) => ({ ...prev, [positionId]: false }));
    }
  }

  async function saveAutoRebalanceSettings(position: ApiPosition) {
    const positionId = position.id;
    const draft = settingsDraftById[positionId] ?? EMPTY_SETTINGS_DRAFT;
    const rawBuffer = draft.bufferTicks.trim();
    const rawTicksBelow = draft.ticksBelowPrice.trim();
    const rawTicksAbove = draft.ticksAbovePrice.trim();
    const rawReinvestThreshold = draft.reinvestThresholdPct.trim();
    const parsedBuffer = Number(rawBuffer);
    const parsedTicksBelow = Number(rawTicksBelow);
    const parsedTicksAbove = Number(rawTicksAbove);
    const parsedReinvestThreshold = Number(rawReinvestThreshold);
    const isNonNegativeInt = (value: number, raw: string) =>
      raw.length > 0 && Number.isInteger(value) && value >= 0;
    const isThresholdInt = (value: number, raw: string) =>
      raw.length > 0 && Number.isInteger(value) && value >= 1 && value <= 100;
    if (
      !isNonNegativeInt(parsedBuffer, rawBuffer) ||
      !isNonNegativeInt(parsedTicksBelow, rawTicksBelow) ||
      !isNonNegativeInt(parsedTicksAbove, rawTicksAbove) ||
      !isThresholdInt(parsedReinvestThreshold, rawReinvestThreshold)
    ) {
      setRowMessages((prev) => ({ ...prev, [positionId]: t("positions.list.autoSettingsInvalid") }));
      return;
    }

    setRowBusy((prev) => ({ ...prev, [positionId]: true }));
    setRowMessages((prev) => ({ ...prev, [positionId]: null }));
    try {
      const auto = parseAutoRebalanceSettings(position.automation);
      const clamped = clampAutoRebalanceBufferSettings({
        bufferTicks: parsedBuffer,
        bufferInsideEnabled: draft.bufferInsideEnabled,
        ticksBelowPrice: parsedTicksBelow,
        ticksAbovePrice: parsedTicksAbove,
      });
      await persistAutoRebalance(position, {
        enabled: auto.enabled,
        bufferTicks: clamped.bufferTicks,
        bufferInsideEnabled: draft.bufferInsideEnabled,
        ticksBelowPrice: parsedTicksBelow,
        ticksAbovePrice: parsedTicksAbove,
        preMintSwapMode: draft.preMintSwapMode,
        reinvestEnabled: draft.reinvestEnabled,
        reinvestThresholdPct: parsedReinvestThreshold,
      });
      setSettingsOpenId(null);
      if (clamped.bufferTicks !== parsedBuffer) {
        setRowMessages((prev) => ({
          ...prev,
          [positionId]: t("positions.list.autoSettingsBufferClamped", {
            max: clamped.bufferTicks,
          }),
        }));
      } else {
        setRowMessages((prev) => ({ ...prev, [positionId]: t("positions.list.autoSettingsSaved") }));
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : "";
      if (msg === "auto_rebalance_slot_limit") {
        navigate("/billing");
      }
      setRowMessages((prev) => ({ ...prev, [positionId]: getAutoRebalancePatchErrorMessage(error) }));
    } finally {
      setRowBusy((prev) => ({ ...prev, [positionId]: false }));
    }
  }

  function toggleSettingsEditor(position: ApiPosition) {
    if (settingsOpenId === position.id) {
      setSettingsOpenId(null);
      return;
    }
    const auto = parseAutoRebalanceSettings(position.automation);
    const suggested = resolveSuggestedAutoRebalanceTicks(position.automation);
    setSettingsDraftById((prev) => ({
      ...prev,
      [position.id]: {
        bufferTicks:
          auto.bufferTicks !== null ? String(auto.bufferTicks) : String(suggested.bufferTicks),
        bufferInsideEnabled: auto.bufferInsideEnabled,
        ticksBelowPrice:
          auto.ticksBelowPrice !== null ? String(auto.ticksBelowPrice) : String(suggested.ticksBelowPrice),
        ticksAbovePrice:
          auto.ticksAbovePrice !== null ? String(auto.ticksAbovePrice) : String(suggested.ticksAbovePrice),
        preMintSwapMode: auto.preMintSwapMode,
        reinvestEnabled: auto.reinvest.enabled,
        reinvestThresholdPct: String(auto.reinvest.thresholdPct),
      },
    }));
    setSettingsOpenId(position.id);
  }

  return (
    <div>
      <div className="position-list-toolbar">
        <h2 className="position-list-toolbar-title">{t("positions.list.title")}</h2>
        <div className="position-list-toolbar-actions">
          <div className="position-status-filter-wrap" ref={statusFilterRef}>
            <div className={`position-status-dropdown ${statusFilterOpen ? "is-open" : ""}`}>
              <button
                type="button"
                className="position-status-dropdown-trigger"
                disabled={loading}
                aria-expanded={statusFilterOpen}
                onClick={() => setStatusFilterOpen((o) => !o)}
              >
                {t("positions.list.statusFilterLabel")}
              </button>
              {statusFilterOpen ? (
                <div className="position-status-dropdown-panel" role="group">
                  <label className="position-status-checkbox">
                    <input
                      type="checkbox"
                      checked={statusFilter.inRange}
                      onChange={(e) =>
                        setStatusFilter((s) => ({ ...s, inRange: e.target.checked }))
                      }
                    />
                    <span>{t("positions.list.statusInRange")}</span>
                  </label>
                  <label className="position-status-checkbox">
                    <input
                      type="checkbox"
                      checked={statusFilter.outOfRange}
                      onChange={(e) =>
                        setStatusFilter((s) => ({ ...s, outOfRange: e.target.checked }))
                      }
                    />
                    <span>{t("positions.list.statusOutOfRange")}</span>
                  </label>
                  <label className="position-status-checkbox">
                    <input
                      type="checkbox"
                      checked={statusFilter.closed}
                      onChange={(e) =>
                        setStatusFilter((s) => ({ ...s, closed: e.target.checked }))
                      }
                    />
                    <span>{t("positions.list.statusClosed")}</span>
                  </label>
                </div>
              ) : null}
            </div>
          </div>
          <div className="position-list-toolbar-actions-right">
            <button
              type="button"
              disabled={refreshing || loading || refreshBlocked}
              title={refreshBlocked ? t("positions.list.refreshBlockedRebalance") : undefined}
              onClick={() => void refreshSelectedNetwork()}
            >
              {refreshing ? t("positions.list.refreshing") : t("positions.list.refresh")}
            </button>
            <Link
              to={hasRecoveringOrphanOnChain ? "#" : "/positions/new"}
              onClick={(e) => {
                if (hasRecoveringOrphanOnChain) e.preventDefault();
              }}
            >
              <button
                type="button"
                className="primary"
                disabled={hasRecoveringOrphanOnChain}
                title={
                  hasRecoveringOrphanOnChain
                    ? t("positions.list.newBlockedRecovering")
                    : undefined
                }
              >
                {t("positions.list.new")}
              </button>
            </Link>
          </div>
        </div>
      </div>
      {listMessage ? <p className="muted">{listMessage}</p> : null}
      {wcChainBlockedForView ? (
        <p className="muted" style={{ marginBottom: "0.75rem" }}>
          {wcAutoRebalanceChainIds.length === 0
            ? t("positions.list.autoRebalanceWcNoneBanner")
            : t("positions.list.autoRebalanceWcNetworkBanner", {
                network: currentNetworkName,
                supported: supportedNetworkNames,
              })}
        </p>
      ) : null}
      {loading ? (
        <p className="muted">{t("positions.list.loading")}</p>
      ) : loadError ? (
        <p className="muted">
          {t("positions.list.loadError")}: {loadError}
        </p>
      ) : visiblePositions.length === 0 ? (
        <p className="muted">
          {chainPositions.length === 0
            ? t("positions.list.emptyForNetwork", { chainId })
            : t("positions.list.emptyFilterResult")}
        </p>
      ) : (
        <ul className="stack position-list" style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {visiblePositions.map((p) => {
            const sync = parseSyncSnapshot(p.automation);
            const auto = parseAutoRebalanceSettings(p.automation);
            const dotStatus = deriveDotStatus(sync, auto, p.automation);
            const kind = derivePositionKind(p);
            const kindLabel =
              kind === "active"
                ? t("positions.list.kindActive")
                : kind === "empty"
                  ? t("positions.list.kindEmpty")
                  : kind === "closed"
                    ? t("positions.list.kindClosed")
                    : t("positions.list.kindUnsynced");
            const token0Info = resolveToken(tokenMapByChain, p.chainId, sync.token0);
            const token1Info = resolveToken(tokenMapByChain, p.chainId, sync.token1);
            const symbolPair =
              token0Info.symbol && token1Info.symbol
                ? `${token0Info.symbol} / ${token1Info.symbol}`
                : null;
            const feeText = sync.fee !== null ? formatFeePercent(sync.fee) : t("positions.list.feeUnknown");
            const chainName =
              registryNetworks?.find((n) => n.chainId === p.chainId)?.name ??
              `${t("positions.list.chain")} ${p.chainId}`;
            const canFormatAmounts =
              token0Info.decimals !== null && token1Info.decimals !== null;
            const sym0 = token0Info.symbol;
            const sym1 = token1Info.symbol;
            const dec0 = token0Info.decimals;
            const dec1 = token1Info.decimals;
            const tickLo = sync.tickLower !== null ? Math.trunc(sync.tickLower) : null;
            const tickHi = sync.tickUpper !== null ? Math.trunc(sync.tickUpper) : null;
            const canShowRange =
              tickLo !== null &&
              tickHi !== null &&
              canFormatAmounts &&
              sym0 !== null &&
              sym1 !== null;
            const showRange = canShowRange;
            const fee0 = sync.uncollectedFees0 ?? sync.tokensOwed0;
            const fee1 = sync.uncollectedFees1 ?? sync.tokensOwed1;
            const positionPairText =
              canFormatAmounts && sync.amount0 !== null && sync.amount1 !== null && sym0 && sym1
                ? t("positions.list.tokenPairAmounts", {
                    a0: formatAmountHumanFixed(
                      sync.amount0,
                      dec0!,
                      POSITION_LIST_HUMAN_DECIMALS,
                    ),
                    sym0,
                    a1: formatAmountHumanFixed(
                      sync.amount1,
                      dec1!,
                      POSITION_LIST_HUMAN_DECIMALS,
                    ),
                    sym1,
                  })
                : null;
            const feesPairText =
              canFormatAmounts && fee0 !== null && fee1 !== null && sym0 && sym1
                ? t("positions.list.tokenPairAmounts", {
                    a0: formatAmountHumanFixed(fee0, dec0!, POSITION_LIST_HUMAN_DECIMALS),
                    sym0,
                    a1: formatAmountHumanFixed(fee1, dec1!, POSITION_LIST_HUMAN_DECIMALS),
                    sym1,
                  })
                : null;
            const positionUsdText =
              canFormatAmounts && sync.amount0 !== null && sync.amount1 !== null
                ? formatUsdApproxFromAmounts(
                    sync.amount0,
                    sync.amount1,
                    dec0!,
                    dec1!,
                    sync.sqrtPriceX96,
                    sym0,
                    sym1,
                    i18n.language,
                  )
                : null;
            const feesUsdText =
              canFormatAmounts && fee0 !== null && fee1 !== null
                ? formatUsdApproxFromAmounts(
                    fee0,
                    fee1,
                    dec0!,
                    dec1!,
                    sync.sqrtPriceX96,
                    sym0,
                    sym1,
                    i18n.language,
                  )
                : null;
            const autoEnabled = auto.enabled;
            const isBusy = Boolean(rowBusy[p.id]) || refreshing;
            const wcAutoBlocked =
              walletMode === "wc" && !isWcAutoRebalanceAvailable(p.chainId);
            const message = rowMessages[p.id];
            const isSettingsOpen = settingsOpenId === p.id;
            const dotLabel =
              dotStatus === "green"
                ? t("positions.list.statusGreen")
                : dotStatus === "orange"
                  ? t("positions.list.statusOrange")
                  : t("positions.list.statusRed");
            const showSyncError = shouldShowSyncError(p);
            const syncErrorText = showSyncError
              ? p.lastSyncJob?.lastError
                ? t("positions.list.syncError", { detail: p.lastSyncJob.lastError })
                : t("positions.list.syncErrorGeneric")
              : null;

            const isClosedRow = isClosedStyleRow(p);
            const liq = sync.liquidity ?? 0n;
            const owed0 = snapshotOwed0(sync);
            const owed1 = snapshotOwed1(sync);
            const feeLike0 = snapshotFeeOrOwed0(sync);
            const feeLike1 = snapshotFeeOrOwed1(sync);
            const canCollectFees =
              liq > 0n &&
              (feeLike0 > 0n || feeLike1 > 0n) &&
              !auto.reinvest.enabled;
            const canCollectOwed = liq === 0n && (owed0 > 0n || owed1 > 0n);
            const canWithdrawLiquidity = isClosedRow && liq > 0n;
            const canBurn = liq === 0n && owed0 === 0n && owed1 === 0n;
            const closedExpanded = Boolean(expandedClosedIds[p.id]);

            return (
            <li key={p.id}>
              <div className="card position-row">
                <div className="position-row-top">
                  <div className="position-row-main">
                    <span
                      className={`status-dot ${dotStatus}`}
                      title={dotLabel}
                      aria-label={dotLabel}
                    />
                    <div className="position-meta">
                      <div className="position-title-line">
                        <Link
                          to={`/positions/${p.id}`}
                          className="position-title-link"
                          onClick={(e) => e.stopPropagation()}
                        >
                          NFT #{p.nftTokenId}
                        </Link>
                        <span className="pill">{t("positions.list.v3Badge")}</span>
                        <span className={`pill pill-kind-${kind}`}>{kindLabel}</span>
                        {p.recovering ? (
                          <span className="pill pill-kind-unsynced">{t("positions.list.recoveringBadge")}</span>
                        ) : null}
                        <PositionPerformanceBlock
                          performance={p.performance}
                          autoEnabled={autoEnabled}
                        />
                        {isClosedRow ? (
                          <button
                            type="button"
                            className="position-row-expand"
                            aria-expanded={closedExpanded}
                            disabled={isBusy}
                            onClick={() => toggleClosedRowExpanded(p.id)}
                          >
                            {closedExpanded ? "▼" : "▶"}
                          </button>
                        ) : null}
                      </div>
                      <div className="position-summary muted">
                        <span className="position-summary-item">{chainName}</span>
                        {symbolPair ? (
                          <span className="position-summary-item">{symbolPair}</span>
                        ) : (
                          <span className="position-summary-item">
                            {t("positions.list.pairUnknown")}
                          </span>
                        )}
                        <span className="position-summary-item">
                          {t("positions.list.fee", { value: feeText })}
                        </span>
                      </div>
                      {positionPairText || feesPairText || showRange ? (
                        <div className="position-stats">
                          {positionPairText ? (
                            <div className="position-stat-row">
                              <span className="position-stat-label">
                                {t("positions.list.statPosition")}
                              </span>
                              <div className="position-stat-value-block">
                                {positionUsdText ? (
                                  <span
                                    className="position-stat-usd"
                                    title={t("positions.list.usdApproxHint")}
                                  >
                                    ~{positionUsdText}
                                  </span>
                                ) : null}
                                <span
                                  className={
                                    positionUsdText ? "position-stat-tokens muted" : "position-stat-value muted"
                                  }
                                >
                                  {positionPairText}
                                </span>
                              </div>
                            </div>
                          ) : null}
                          {feesPairText ? (
                            <div className="position-stat-row">
                              <span className="position-stat-label">
                                {t("positions.list.statUncollectedFees")}
                              </span>
                              <div className="position-stat-value-block">
                                {feesUsdText ? (
                                  <span
                                    className="position-stat-usd"
                                    title={t("positions.list.usdApproxHint")}
                                  >
                                    ~{feesUsdText}
                                  </span>
                                ) : null}
                                <span
                                  className={
                                    feesUsdText ? "position-stat-tokens muted" : "position-stat-value muted"
                                  }
                                >
                                  {feesPairText}
                                </span>
                              </div>
                            </div>
                          ) : null}
                          {showRange && tickLo !== null && tickHi !== null && sym0 && sym1 ? (
                            <PositionPriceRangeBar
                              tickLower={tickLo}
                              tickUpper={tickHi}
                              sqrtPriceX96={sync.sqrtPriceX96}
                              decimals0={dec0!}
                              decimals1={dec1!}
                              symbol0={sym0}
                              symbol1={sym1}
                              language={i18n.language}
                              quoteInverted={priceQuoteInvertedById[p.id] ?? false}
                              onToggleQuoteInverted={() =>
                                setPriceQuoteInvertedById((prev) => ({
                                  ...prev,
                                  [p.id]: !(prev[p.id] ?? false),
                                }))
                              }
                            />
                          ) : null}
                        </div>
                      ) : null}
                      {p.label ? <div className="muted">{p.label}</div> : null}
                    </div>
                  </div>
                </div>

                <div className="position-automation-bar">
                  <button
                    type="button"
                    className={autoEnabled ? "rebalance-toggle-enabled" : "rebalance-toggle-disabled"}
                    disabled={isBusy || (wcAutoBlocked && !autoEnabled)}
                    title={
                      wcAutoBlocked && !autoEnabled
                        ? t("positions.list.autoRebalanceWcDevelopment")
                        : autoEnabled
                          ? t("positions.list.disableAutoRebalanceHint")
                          : t("positions.list.enableAutoRebalanceHint")
                    }
                    onClick={() => void toggleAutoRebalance(p)}
                  >
                    {autoEnabled
                      ? t("positions.list.disableAutoRebalance")
                      : t("positions.list.enableAutoRebalance")}
                  </button>
                  {!isClosedRow ? (
                    <button
                      type="button"
                      className="position-automation-settings"
                      disabled={isBusy}
                      title={t("positions.list.autoRebalanceSettingsHint")}
                      onClick={() => toggleSettingsEditor(p)}
                    >
                      {t("positions.list.autoRebalanceSettings")}
                    </button>
                  ) : null}
                </div>
                {!isClosedRow && wcAutoBlocked && !autoEnabled ? (
                  <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.85rem" }}>
                    {t("positions.list.autoRebalanceWcRowHint")}
                  </p>
                ) : null}

                {p.recovering || p.recoveryActionable ? (
                  <div className="position-lifecycle-actions">
                    <button
                      type="button"
                      className={
                        p.recovering ? "rebalance-toggle-enabled" : "rebalance-toggle-disabled"
                      }
                      disabled={isBusy}
                      title={
                        p.recovering
                          ? t("positions.list.stopRecovery")
                          : t("positions.list.startRecovery")
                      }
                      onClick={() => void toggleRecovery(p)}
                    >
                      {p.recovering
                        ? t("positions.list.stopRecovery")
                        : t("positions.list.startRecovery")}
                    </button>
                    {p.nftTrackingDrift ? (
                      <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.85rem" }}>
                        {t("positions.list.nftTrackingDrift")}
                      </p>
                    ) : p.recoveryLastFailureReason === "insufficient_wallet" ? (
                      <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.85rem" }}>
                        {t("positions.list.recoveryInsufficientWallet")}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void runArchivePosition(p)}
                    >
                      {t("positions.list.deletePosition")}
                    </button>
                  </div>
                ) : null}

                {isClosedRow && closedExpanded ? (
                  <div className="position-closed-actions">
                    <button
                      type="button"
                      disabled={isBusy || !canWithdrawLiquidity}
                      title={
                        canWithdrawLiquidity
                          ? t("positions.list.withdrawLiquidityHint")
                          : t("positions.list.withdrawLiquidityDisabledHint")
                      }
                      onClick={() => void runPrepareSingleTx(p, "close")}
                    >
                      {t("positions.list.withdrawLiquidityButton")}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || !canCollectFees}
                      title={
                        canCollectFees
                          ? t("positions.list.collectFeesHint")
                          : auto.reinvest.enabled
                            ? t("positions.list.collectFeesBlockedReinvestHint")
                            : t("positions.list.collectFeesDisabledHint")
                      }
                      onClick={() => void runPrepareSingleTx(p, "collect")}
                    >
                      {t("positions.list.collectFeesButton")}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || !canCollectOwed}
                      title={
                        canCollectOwed
                          ? t("positions.list.collectOwedHint")
                          : t("positions.list.collectOwedDisabledHint")
                      }
                      onClick={() => void runPrepareSingleTx(p, "collect")}
                    >
                      {t("positions.list.collectOwedButton")}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy || !canBurn}
                      title={
                        canBurn
                          ? t("positions.list.burnHint")
                          : t("positions.list.burnDisabledHint")
                      }
                      onClick={() => void runPrepareSingleTx(p, "burn")}
                    >
                      {t("positions.list.burnButton")}
                    </button>
                  </div>
                ) : null}

                {isSettingsOpen && !isClosedRow ? (
                  <div className="position-settings">
                    <div className="position-settings-buffer">
                      <label className="position-settings-reinvest-row">
                        <span className="muted">{t("positions.list.ticksBelowPrice")}</span>
                        <input
                          className="position-settings-reinvest-threshold"
                          inputMode="numeric"
                          value={settingsDraftById[p.id]?.ticksBelowPrice ?? ""}
                          onChange={(event) =>
                            setSettingsDraftById((prev) => ({
                              ...prev,
                              [p.id]: mergeSettingsDraft(prev[p.id], { ticksBelowPrice: event.target.value }),
                            }))
                          }
                          placeholder="0"
                        />
                      </label>
                      <label className="position-settings-reinvest-row">
                        <span className="muted">{t("positions.list.ticksAbovePrice")}</span>
                        <input
                          className="position-settings-reinvest-threshold"
                          inputMode="numeric"
                          value={settingsDraftById[p.id]?.ticksAbovePrice ?? ""}
                          onChange={(event) =>
                            setSettingsDraftById((prev) => ({
                              ...prev,
                              [p.id]: mergeSettingsDraft(prev[p.id], { ticksAbovePrice: event.target.value }),
                            }))
                          }
                          placeholder="0"
                        />
                      </label>
                    </div>
                    <div className="position-settings-buffer">
                      <label className="position-settings-reinvest-row">
                        <span className="muted">{t("positions.list.bufferTicks")}</span>
                        <input
                          className="position-settings-reinvest-threshold"
                          inputMode="numeric"
                          value={settingsDraftById[p.id]?.bufferTicks ?? ""}
                          onChange={(event) =>
                            setSettingsDraftById((prev) => ({
                              ...prev,
                              [p.id]: mergeSettingsDraft(prev[p.id], { bufferTicks: event.target.value }),
                            }))
                          }
                          placeholder="0"
                        />
                      </label>
                      <label className="position-settings-reinvest-row">
                        <span className="muted">{t("positions.list.bufferInsideEnabled")}</span>
                        <input
                          type="checkbox"
                          className="position-settings-reinvest-checkbox"
                          checked={settingsDraftById[p.id]?.bufferInsideEnabled ?? false}
                          onChange={(event) =>
                            setSettingsDraftById((prev) => ({
                              ...prev,
                              [p.id]: mergeSettingsDraft(prev[p.id], {
                                bufferInsideEnabled: event.target.checked,
                              }),
                            }))
                          }
                        />
                      </label>
                    </div>
                    <label className="position-settings-field">
                      <span className="muted">{t("positions.list.preMintSwapMode")}</span>
                      <select
                        value={settingsDraftById[p.id]?.preMintSwapMode ?? "heuristic"}
                        onChange={(event) => {
                          const value = event.target.value === "exact" ? "exact" : "heuristic";
                          setSettingsDraftById((prev) => ({
                            ...prev,
                            [p.id]: mergeSettingsDraft(prev[p.id], { preMintSwapMode: value }),
                          }));
                        }}
                      >
                        <option value="heuristic">{t("positions.list.preMintSwapModeHeuristic")}</option>
                        <option value="exact">{t("positions.list.preMintSwapModeExact")}</option>
                      </select>
                    </label>
                    <div className="position-settings-reinvest">
                      <label className="position-settings-reinvest-row">
                        <span className="muted">{t("positions.list.reinvestEnabled")}</span>
                        <input
                          type="checkbox"
                          className="position-settings-reinvest-checkbox"
                          checked={settingsDraftById[p.id]?.reinvestEnabled ?? false}
                          onChange={(event) =>
                            setSettingsDraftById((prev) => ({
                              ...prev,
                              [p.id]: mergeSettingsDraft(prev[p.id], {
                                reinvestEnabled: event.target.checked,
                              }),
                            }))
                          }
                        />
                      </label>
                      <label className="position-settings-reinvest-row">
                        <span className="muted">{t("positions.list.reinvestThresholdPct")}</span>
                        <input
                          className="position-settings-reinvest-threshold"
                          inputMode="numeric"
                          maxLength={3}
                          value={settingsDraftById[p.id]?.reinvestThresholdPct ?? "1"}
                          onChange={(event) =>
                            setSettingsDraftById((prev) => ({
                              ...prev,
                              [p.id]: mergeSettingsDraft(prev[p.id], {
                                reinvestThresholdPct: event.target.value,
                              }),
                            }))
                          }
                          placeholder="1"
                        />
                      </label>
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void saveAutoRebalanceSettings(p)}
                    >
                      {t("positions.list.saveAutoSettings")}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setSettingsOpenId(null)}
                    >
                      {t("positions.list.cancel")}
                    </button>
                  </div>
                ) : null}

                {syncErrorText ? (
                  <div className="muted position-row-message">
                    {syncErrorText}
                  </div>
                ) : null}

                {message ? (
                  <div className="muted position-row-message">
                    {message}
                  </div>
                ) : null}
              </div>
            </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
