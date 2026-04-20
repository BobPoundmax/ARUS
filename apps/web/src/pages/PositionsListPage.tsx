import { CHAIN_REGISTRY, TOKENS_BY_CHAIN } from "@arus/contracts";
import { priceDisplayAtTick } from "@arus/domain";
import { Link, useOutletContext } from "react-router-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch, readApiErrorBody } from "../lib/api";
import { sendWcTransaction } from "../lib/walletconnect";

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
};

type PositionKind = "active" | "empty" | "closed" | "unsynced";

type OutletContext = { chainId: number };

type PrepareWc = {
  mode: "wc";
  calls: Array<{ chainId: number; to: string; data: string; value: string }>;
};
type PreparePk = { mode: "pk"; operation: "collect" | "close" | "rebalance"; chainId: number };
type PrepareRes = PrepareWc | PreparePk;

type DotStatus = "green" | "orange" | "red";

const REFRESH_MONITOR_TIMEOUT_MS = 12_000;
const REFRESH_MONITOR_INTERVAL_MS = 1_500;
const SYNC_STALE_TTL_MS = 5 * 60 * 1000;
const AUTO_SYNC_COOLDOWN_MS = 30_000;
const AUTO_SYNC_REFRESH_DELAY_MS = 3_000;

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
};

type AutoRebalanceSettings = {
  enabled: boolean;
  bufferTicks: number | null;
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
  };
}

function parseAutoRebalanceSettings(automation: unknown): AutoRebalanceSettings {
  const automationObj = asRecord(automation);
  const auto = asRecord(automationObj?.autoRebalance);
  const enabled = typeof auto?.enabled === "boolean" ? auto.enabled : false;
  const rawBuffer = asNumber(auto?.bufferTicks);
  const bufferTicks =
    rawBuffer !== null && Number.isFinite(rawBuffer)
      ? Math.max(0, Math.trunc(rawBuffer))
      : null;
  return { enabled, bufferTicks };
}

function buildNextAutomation(
  automation: unknown,
  patch: Partial<{ enabled: boolean; bufferTicks: number }>,
): Record<string, unknown> {
  const automationObj = asRecord(automation) ?? {};
  const prevAuto = asRecord(automationObj.autoRebalance) ?? {};
  const nextAuto: Record<string, unknown> = { ...prevAuto };
  if (patch.enabled !== undefined) nextAuto.enabled = patch.enabled;
  if (patch.bufferTicks !== undefined) nextAuto.bufferTicks = patch.bufferTicks;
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

function resolveToken(chainId: number, address: string | null): ResolvedToken {
  if (!address) return { symbol: null, decimals: null };
  const registry = TOKENS_BY_CHAIN[chainId];
  if (registry) {
    const target = address.toLowerCase();
    for (const info of Object.values(registry)) {
      if (info && info.address.toLowerCase() === target) {
        return { symbol: info.symbol, decimals: info.decimals };
      }
    }
  }
  return { symbol: null, decimals: null };
}

function formatAmount(value: bigint, decimals: number, maxFrac = 6): string {
  if (decimals <= 0) return value.toString();
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const remainder = value % base;
  if (remainder === 0n) return whole.toString();
  const fracStr = remainder.toString().padStart(decimals, "0");
  const trimmed = fracStr.slice(0, Math.min(maxFrac, decimals)).replace(/0+$/, "");
  return trimmed.length > 0 ? `${whole.toString()}.${trimmed}` : whole.toString();
}

/** Locale-aware grouping for Uniswap-style price amounts (tick-derived decimal string). */
function formatPriceAmountString(valueStr: string, language: string): string {
  const n = Number(valueStr);
  if (!Number.isFinite(n)) return valueStr;
  const loc = language.toLowerCase().startsWith("ru") ? "ru-RU" : "en-US";
  const abs = Math.abs(n);
  const maxFrac = abs >= 1000 ? 2 : abs >= 1 ? 5 : 8;
  return new Intl.NumberFormat(loc, { maximumFractionDigits: maxFrac }).format(n);
}

function deriveDotStatus(sync: SyncSnapshot, auto: AutoRebalanceSettings): DotStatus {
  if (!auto.enabled) return "red";
  if (sync.poolTick === null || sync.tickLower === null || sync.tickUpper === null) return "red";
  if (sync.poolTick >= sync.tickLower && sync.poolTick <= sync.tickUpper) return "green";
  if (auto.bufferTicks === null) return "red";

  const distanceToRange =
    sync.poolTick < sync.tickLower
      ? sync.tickLower - sync.poolTick
      : sync.poolTick - sync.tickUpper;
  return distanceToRange <= auto.bufferTicks ? "orange" : "red";
}

function isClosedStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return normalized === "closed" || normalized === "archived" || normalized === "inactive";
}

function isOpenInPool(
  position: ApiPosition,
  opts?: { minSyncedAtMs?: number },
): boolean {
  if (isClosedStatus(position.status)) return false;
  const sync = parseSyncSnapshot(position.automation);
  if (sync.liquidity === null || sync.liquidity <= 0n) return false;
  if (sync.syncedAtMs === null) return false;
  if (opts?.minSyncedAtMs !== undefined && sync.syncedAtMs < opts.minSyncedAtMs) return false;
  return true;
}

/**
 * Classify a position for Uniswap-parity listing: show every NPM NFT owned by the
 * executor on the selected chain, and label what it actually is on-chain.
 */
function derivePositionKind(position: ApiPosition): PositionKind {
  if (isClosedStatus(position.status)) return "closed";
  const sync = parseSyncSnapshot(position.automation);
  if (sync.syncedAtMs === null) return "unsynced";
  if (sync.liquidity === null || sync.liquidity <= 0n) return "empty";
  return "active";
}

function isStalePosition(position: ApiPosition, nowMs: number): boolean {
  if (isClosedStatus(position.status)) return false;
  const sync = parseSyncSnapshot(position.automation);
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

export function PositionsListPage() {
  const { t, i18n } = useTranslation();
  const { chainId } = useOutletContext<OutletContext>();
  const [positions, setPositions] = useState<ApiPosition[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [listMessage, setListMessage] = useState<string | null>(null);
  const [rowBusy, setRowBusy] = useState<Record<string, boolean>>({});
  const [rowMessages, setRowMessages] = useState<Record<string, string | null>>({});
  const [settingsOpenId, setSettingsOpenId] = useState<string | null>(null);
  const [bufferDraftById, setBufferDraftById] = useState<Record<string, string>>({});
  const autoSyncStateRef = useRef<{ chainId: number | null; at: number }>({
    chainId: null,
    at: 0,
  });

  const fetchPositions = useCallback(async (): Promise<ApiPosition[]> => {
    const params = new URLSearchParams({ chainId: String(chainId) });
    const res = await apiFetch(`/positions?${params.toString()}`);
    if (!res.ok) {
      throw new Error(await readApiErrorBody(res));
    }
    const data = (await res.json()) as { positions?: ApiPosition[] };
    return Array.isArray(data.positions) ? data.positions : [];
  }, [chainId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void (async () => {
      try {
        const list = await fetchPositions();
        if (!cancelled) {
          setPositions(list);
        }
      } catch (error) {
        if (!cancelled) {
          const message = error instanceof Error && error.message ? error.message : t("errors.generic");
          setLoadError(message);
          setPositions([]);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchPositions, t]);

  const chainPositions = useMemo(
    () => positions.filter((position) => position.chainId === chainId),
    [positions, chainId],
  );

  const visiblePositions = useMemo(() => {
    const kindOrder: Record<PositionKind, number> = {
      unsynced: 0,
      active: 1,
      empty: 2,
      closed: 3,
    };
    const source = chainPositions.filter((p) => derivePositionKind(p) === "active");
    return [...source].sort(
      (a, b) => kindOrder[derivePositionKind(a)] - kindOrder[derivePositionKind(b)],
    );
  }, [chainPositions]);

  // #region agent log
  useLayoutEffect(() => {
    if (loading || visiblePositions.length === 0) return;
    const row = document.querySelector(".position-row");
    if (!row) return;
    const meta = row.querySelector(".position-meta");
    const rowTop = row.querySelector(".position-row-top");
    const main = row.querySelector(".position-row-main");
    const actions = row.querySelector(".position-actions");
    const statRow = row.querySelector(".position-stat-row");
    const statVal = row.querySelector(".position-stat-value");
    const rect = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    };
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "59a6d5" },
      body: JSON.stringify({
        sessionId: "59a6d5",
        runId: "layout-verify",
        hypothesisId: "H1-H5",
        location: "PositionsListPage.tsx:useLayoutEffect",
        message: "position card layout widths",
        data: {
          rowTop: rect(rowTop),
          main: rect(main),
          actions: rect(actions),
          meta: rect(meta),
          statRow: rect(statRow),
          statVal: rect(statVal),
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
  }, [loading, visiblePositions]);
  // #endregion

  // Auto-sync stale rows for the selected chain so the list converges to the
  // Uniswap-side truth without forcing the user to click Refresh.
  useEffect(() => {
    if (loading) return;
    const now = Date.now();
    const prev = autoSyncStateRef.current;
    if (prev.chainId === chainId && now - prev.at < AUTO_SYNC_COOLDOWN_MS) return;
    const staleRows = chainPositions.filter((p) => isStalePosition(p, now));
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
    const selected = list.filter((position) => position.chainId === chainId);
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

  const refreshSelectedNetwork = useCallback(async () => {
    setRefreshing(true);
    setListMessage(null);
    try {
      const meRes = await apiFetch("/me");
      if (!meRes.ok) {
        setListMessage(`${t("positions.list.refreshFailed")}: ${await readApiErrorBody(meRes)}`);
        return;
      }

      const me = (await meRes.json()) as { wallet?: { executorAddress?: string } | null };
      const executorAddress = me.wallet?.executorAddress;
      if (!executorAddress) {
        setListMessage(t("positions.list.refreshNoWallet"));
        return;
      }

      const discoverRes = await apiFetch("/positions/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chainId, address: executorAddress }),
      });
      if (!discoverRes.ok) {
        setListMessage(`${t("positions.list.refreshFailed")}: ${await readApiErrorBody(discoverRes)}`);
        return;
      }
      const discover = (await discoverRes.json()) as {
        positionsFound?: number;
        positionsInserted?: number;
      };

      const refreshStartedAtMs = Date.now();
      const latestPositions = await fetchPositions();
      setPositions(latestPositions);

      const selected = latestPositions.filter((position) => position.chainId === chainId);
      const queuedIds = await queueSyncForSelectedNetwork(latestPositions);
      const queuedIdSet = new Set(queuedIds);
      const queued = queuedIds.length;
      const failed = Math.max(0, selected.length - queued);

      let monitoredPositions = latestPositions;
      let synced = queued > 0
        ? countFreshSyncedPositions(monitoredPositions, queuedIdSet, refreshStartedAtMs)
        : 0;

      if (queued > 0) {
        setListMessage(t("positions.list.monitoringSync", { synced, total: queued }));
        const deadline = Date.now() + REFRESH_MONITOR_TIMEOUT_MS;
        while (Date.now() < deadline && synced < queued) {
          await wait(REFRESH_MONITOR_INTERVAL_MS);
          try {
            const polled = await fetchPositions();
            monitoredPositions = polled;
            setPositions(polled);
            synced = countFreshSyncedPositions(polled, queuedIdSet, refreshStartedAtMs);
            setListMessage(t("positions.list.monitoringSync", { synced, total: queued }));
          } catch {
            break;
          }
        }
      }

      const active = monitoredPositions.filter(
        (position) =>
          position.chainId === chainId &&
          isOpenInPool(position, { minSyncedAtMs: refreshStartedAtMs }),
      ).length;

      if (queued > 0 && synced < queued) {
        setListMessage(
          t("positions.list.refreshPartial", {
            found: Number(discover.positionsFound ?? 0),
            inserted: Number(discover.positionsInserted ?? 0),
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
            queued,
            synced,
            active,
            failed,
          }),
        );
      }
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : t("errors.generic");
      setListMessage(`${t("positions.list.refreshFailed")}: ${message}`);
    } finally {
      setRefreshing(false);
    }
  }, [chainId, fetchPositions, queueSyncForSelectedNetwork, t]);

  const persistAutoRebalance = useCallback(
    async (
      position: ApiPosition,
      patch: Partial<{ enabled: boolean; bufferTicks: number }>,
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
      setPositions((prev) =>
        prev.map((item) =>
          item.id === position.id ? { ...item, automation: nextAutomation } : item,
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
      const nextEnabled = !auto.enabled;
      await persistAutoRebalance(position, {
        enabled: nextEnabled,
        bufferTicks: auto.bufferTicks ?? 0,
      });
      setRowMessages((prev) => ({
        ...prev,
        [positionId]: nextEnabled
          ? t("positions.list.autoEnabled")
          : t("positions.list.autoDisabled"),
      }));
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : t("errors.generic");
      setRowMessages((prev) => ({ ...prev, [positionId]: message }));
    } finally {
      setRowBusy((prev) => ({ ...prev, [positionId]: false }));
    }
  }

  async function saveBufferTicks(position: ApiPosition) {
    const positionId = position.id;
    const raw = (bufferDraftById[positionId] ?? "").trim();
    const parsed = Number(raw);
    if (!raw || !Number.isInteger(parsed) || parsed < 0) {
      setRowMessages((prev) => ({ ...prev, [positionId]: t("positions.list.bufferInvalid") }));
      return;
    }

    setRowBusy((prev) => ({ ...prev, [positionId]: true }));
    setRowMessages((prev) => ({ ...prev, [positionId]: null }));
    try {
      const auto = parseAutoRebalanceSettings(position.automation);
      await persistAutoRebalance(position, {
        enabled: auto.enabled,
        bufferTicks: parsed,
      });
      setSettingsOpenId(null);
      setRowMessages((prev) => ({ ...prev, [positionId]: t("positions.list.bufferSaved") }));
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : t("errors.generic");
      setRowMessages((prev) => ({ ...prev, [positionId]: message }));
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
    setBufferDraftById((prev) => ({
      ...prev,
      [position.id]: auto.bufferTicks !== null ? String(auto.bufferTicks) : "",
    }));
    setSettingsOpenId(position.id);
  }

  async function runManualRebalance(position: ApiPosition) {
    const positionId = position.id;
    setRowBusy((prev) => ({ ...prev, [positionId]: true }));
    setRowMessages((prev) => ({ ...prev, [positionId]: null }));
    try {
      const prep = await apiFetch(`/positions/${positionId}/prepare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "rebalance" }),
      });
      if (!prep.ok) {
        const prepError = await readApiErrorBody(prep);
        setRowMessages((prev) => ({ ...prev, [positionId]: prepError }));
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
          const notify = await apiFetch("/tx/notify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ txHash, chainId: call.chainId }),
          });
          if (!notify.ok) break;
        }
        setRowMessages((prev) => ({
          ...prev,
          [positionId]: `${t("positions.detail.txSent")}: ${txHashes[txHashes.length - 1] ?? "unknown"}`,
        }));
        return;
      }

      const exec = await apiFetch(`/positions/${positionId}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "rebalance" }),
      });
      if (!exec.ok) {
        const execError = await readApiErrorBody(exec);
        setRowMessages((prev) => ({ ...prev, [positionId]: execError }));
        return;
      }
      const out = (await exec.json()) as { txHashes?: string[] };
      const txHashes = Array.isArray(out.txHashes) ? out.txHashes : [];
      setRowMessages((prev) => ({
        ...prev,
        [positionId]: `${t("positions.detail.txSent")}: ${txHashes[txHashes.length - 1] ?? "unknown"}`,
      }));
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : t("errors.generic");
      setRowMessages((prev) => ({ ...prev, [positionId]: message }));
    } finally {
      setRowBusy((prev) => ({ ...prev, [positionId]: false }));
    }
  }

  return (
    <div>
      <div className="row" style={{ marginBottom: "0.75rem" }}>
        <h2 style={{ margin: 0 }}>{t("positions.list.title")}</h2>
        <div className="position-list-top-actions">
          <button
            type="button"
            disabled={refreshing || loading}
            onClick={() => void refreshSelectedNetwork()}
          >
            {refreshing ? t("positions.list.refreshing") : t("positions.list.refresh")}
          </button>
          <Link to="/positions/new">
            <button type="button" className="primary">
              {t("positions.list.new")}
            </button>
          </Link>
        </div>
      </div>
      {listMessage ? <p className="muted">{listMessage}</p> : null}
      {loading ? (
        <p className="muted">{t("positions.list.loading")}</p>
      ) : loadError ? (
        <p className="muted">
          {t("positions.list.loadError")}: {loadError}
        </p>
      ) : visiblePositions.length === 0 ? (
        <p className="muted">{t("positions.list.emptyActiveForNetwork", { chainId })}</p>
      ) : (
        <ul className="stack position-list" style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {visiblePositions.map((p) => {
            const sync = parseSyncSnapshot(p.automation);
            const auto = parseAutoRebalanceSettings(p.automation);
            const dotStatus = deriveDotStatus(sync, auto);
            const kind = derivePositionKind(p);
            const kindLabel =
              kind === "active"
                ? t("positions.list.kindActive")
                : kind === "empty"
                  ? t("positions.list.kindEmpty")
                  : kind === "closed"
                    ? t("positions.list.kindClosed")
                    : t("positions.list.kindUnsynced");
            const token0Info = resolveToken(p.chainId, sync.token0);
            const token1Info = resolveToken(p.chainId, sync.token1);
            const symbolPair =
              token0Info.symbol && token1Info.symbol
                ? `${token0Info.symbol} / ${token1Info.symbol}`
                : null;
            const feeText = sync.fee !== null ? formatFeePercent(sync.fee) : t("positions.list.feeUnknown");
            const chainName = CHAIN_REGISTRY[String(p.chainId)]?.name ?? `${t("positions.list.chain")} ${p.chainId}`;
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
            const minPrice =
              canShowRange
                ? priceDisplayAtTick(tickLo, dec0!, dec1!, sym0, sym1)
                : null;
            const maxPrice =
              canShowRange
                ? priceDisplayAtTick(tickHi, dec0!, dec1!, sym0, sym1)
                : null;
            const showRange = Boolean(minPrice && maxPrice);
            const positionPairText =
              canFormatAmounts && sync.amount0 !== null && sync.amount1 !== null && sym0 && sym1
                ? t("positions.list.tokenPairAmounts", {
                    a0: formatAmount(sync.amount0, dec0!),
                    sym0,
                    a1: formatAmount(sync.amount1, dec1!),
                    sym1,
                  })
                : null;
            const feesPairText =
              canFormatAmounts && sync.tokensOwed0 !== null && sync.tokensOwed1 !== null && sym0 && sym1
                ? t("positions.list.tokenPairAmounts", {
                    a0: formatAmount(sync.tokensOwed0, dec0!),
                    sym0,
                    a1: formatAmount(sync.tokensOwed1, dec1!),
                    sym1,
                  })
                : null;
            const autoEnabled = auto.enabled;
            const isBusy = Boolean(rowBusy[p.id]) || refreshing;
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
                        >
                          NFT #{p.nftTokenId}
                        </Link>
                        <span className="pill">{t("positions.list.v3Badge")}</span>
                        <span className={`pill pill-kind-${kind}`}>{kindLabel}</span>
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
                        <div className="position-stats muted">
                          {positionPairText ? (
                            <div className="position-stat-row">
                              <span className="position-stat-label">
                                {t("positions.list.statPosition")}
                              </span>
                              <span className="position-stat-value">{positionPairText}</span>
                            </div>
                          ) : null}
                          {feesPairText ? (
                            <div className="position-stat-row">
                              <span className="position-stat-label">
                                {t("positions.list.statUncollectedFees")}
                              </span>
                              <span className="position-stat-value">{feesPairText}</span>
                            </div>
                          ) : null}
                          {showRange && minPrice && maxPrice ? (
                            <>
                              <div className="position-stat-row">
                                <span className="position-stat-label">
                                  {t("positions.list.rangeMin")}
                                </span>
                                <span className="position-stat-value">
                                  {t("positions.list.priceAsPair", {
                                    amount: formatPriceAmountString(minPrice.valueStr, i18n.language),
                                    quote: minPrice.quoteSymbol,
                                    base: minPrice.baseSymbol,
                                  })}
                                </span>
                              </div>
                              <div className="position-stat-row">
                                <span className="position-stat-label">
                                  {t("positions.list.rangeMax")}
                                </span>
                                <span className="position-stat-value">
                                  {t("positions.list.priceAsPair", {
                                    amount: formatPriceAmountString(maxPrice.valueStr, i18n.language),
                                    quote: maxPrice.quoteSymbol,
                                    base: maxPrice.baseSymbol,
                                  })}
                                </span>
                              </div>
                            </>
                          ) : null}
                        </div>
                      ) : null}
                      {p.label ? <div className="muted">{p.label}</div> : null}
                    </div>
                  </div>
                  <div className="position-actions">
                    <button
                      type="button"
                      className={autoEnabled ? "rebalance-toggle-enabled" : "rebalance-toggle-disabled"}
                      disabled={isBusy}
                      title={
                        autoEnabled
                          ? t("positions.list.disableAutoRebalanceHint")
                          : t("positions.list.enableAutoRebalanceHint")
                      }
                      onClick={() => void toggleAutoRebalance(p)}
                    >
                      {autoEnabled
                        ? t("positions.list.disableAutoRebalance")
                        : t("positions.list.enableAutoRebalance")}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      title={t("positions.list.manualRebalanceHint")}
                      onClick={() => void runManualRebalance(p)}
                    >
                      {t("positions.list.manualRebalance")}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      title={t("positions.list.autoRebalanceSettingsHint")}
                      onClick={() => toggleSettingsEditor(p)}
                    >
                      {t("positions.list.autoRebalanceSettings")}
                    </button>
                  </div>
                </div>

                {isSettingsOpen ? (
                  <div className="position-settings">
                    <label className="position-settings-field">
                      <span className="muted">{t("positions.list.bufferTicks")}</span>
                      <input
                        inputMode="numeric"
                        value={bufferDraftById[p.id] ?? ""}
                        onChange={(event) =>
                          setBufferDraftById((prev) => ({
                            ...prev,
                            [p.id]: event.target.value,
                          }))
                        }
                        placeholder="0"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void saveBufferTicks(p)}
                    >
                      {t("positions.list.saveBufferTicks")}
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
