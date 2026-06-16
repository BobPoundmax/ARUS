import { useAllRegistryTokens, useRegistryNetworks, resolveTokenFromMap } from "../hooks/useRegistry";
import { PositionPriceRangeBar } from "../components/PositionPriceRangeBar";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { apiFetch, ME_SYNCED_EVENT, readApiErrorBody, SESSION_READY_EVENT } from "../lib/api";
import { PositionChainSection } from "../components/PositionChainSection";
import { PositionPerformanceBlock } from "../components/PositionPerformanceBlock";
import {
  ManualRebalanceConfirmModal,
  type RebalancePreview,
} from "../components/ManualRebalanceConfirmModal";
import type { PositionPerformanceDto } from "../lib/positionPerformanceDisplay";
import { formatUsdApproxFromAmounts } from "../lib/positionUsd";
import { parseAutoRebalanceSettings } from "../lib/positionAutomation";
import { resolveSuggestedAutoRebalanceTicks } from "@arus/domain";
import {
  clearRebalanceInFlight,
  isRebalanceInFlightForPosition,
  setRebalanceInFlight,
} from "../lib/rebalanceSession";
import {
  creditBalanceAllowsRebalance,
  settlePlatformFeeAfterTx,
  type SettlePlatformFeeOperation,
} from "../lib/platformFeeSettle";
import { syncPositionWithRetry } from "../lib/positionSync";
import { fetchRebalanceJobStatus } from "../lib/rebalanceStatus";
import { formatRebalanceWorkerError, type RebalancePollState } from "../lib/rebalanceError";
import { agentDebugLog } from "../lib/agentDebugLog";
import { sendWcTransaction } from "../lib/walletconnect";

type ApiPosition = {
  id: string;
  userId: string;
  chainId: number;
  nftTokenId: string;
  poolAddress: string | null;
  label: string | null;
  status: string;
  automation?: Record<string, unknown> | null;
  createdAt: string;
  performance?: PositionPerformanceDto | null;
  rebalanceInFlight?: boolean;
};

type PrepareWc = {
  mode: "wc";
  calls: Array<{ chainId: number; to: string; data: string; value: string }>;
};
type PreparePk = { mode: "pk"; operation: "collect" | "close" | "rebalance" | "burn"; chainId: number };
type PrepareRes = PrepareWc | PreparePk;

type PositionKind = "active" | "empty" | "closed" | "unsynced";

type SyncSnapshot = {
  token0: string | null;
  token1: string | null;
  fee: number | null;
  tickLower: number | null;
  tickUpper: number | null;
  amount0: bigint | null;
  amount1: bigint | null;
  tokensOwed0: bigint | null;
  tokensOwed1: bigint | null;
  uncollectedFees0: bigint | null;
  uncollectedFees1: bigint | null;
  liquidity: bigint | null;
  syncedAtMs: number | null;
  sqrtPriceX96: bigint | null;
  poolTick: number | null;
};

type ResolvedToken = {
  symbol: string | null;
  decimals: number | null;
};

const POSITION_LIST_HUMAN_DECIMALS = 6;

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

function parseSyncSnapshot(automation: unknown): SyncSnapshot {
  const automationObj = asRecord(automation);
  const sync = asRecord(automationObj?.syncSnapshot);
  return {
    token0: asString(sync?.token0),
    token1: asString(sync?.token1),
    fee: asNumber(sync?.fee),
    tickLower: asNumber(sync?.tickLower),
    tickUpper: asNumber(sync?.tickUpper),
    amount0: asBigInt(sync?.amount0),
    amount1: asBigInt(sync?.amount1),
    tokensOwed0: asBigInt(sync?.tokensOwed0),
    tokensOwed1: asBigInt(sync?.tokensOwed1),
    uncollectedFees0: asBigInt(sync?.uncollectedFees0),
    uncollectedFees1: asBigInt(sync?.uncollectedFees1),
    liquidity: asBigInt(sync?.liquidity),
    syncedAtMs: asTimestampMs(sync?.syncedAt),
    sqrtPriceX96: asBigInt(sync?.sqrtPriceX96),
    poolTick: asNumber(sync?.poolTick),
  };
}

function formatFeePercent(fee: number): string {
  const percent = fee / 10_000;
  return `${percent.toFixed(4).replace(/\.?0+$/, "")}%`;
}

function resolveToken(
  tokenMapByChain: Record<number, import("../hooks/useRegistry").RegistryToken[]> | undefined,
  chainId: number,
  address: string | null,
): ResolvedToken {
  const r = resolveTokenFromMap(tokenMapByChain, chainId, address);
  return { symbol: r.symbol, decimals: r.decimals };
}

function truncateToHumanDecimalPlaces(value: bigint, tokenDecimals: number, humanPlaces: number): bigint {
  if (humanPlaces <= 0) return value;
  if (tokenDecimals <= humanPlaces) return value;
  const quantum = 10n ** BigInt(tokenDecimals - humanPlaces);
  return (value / quantum) * quantum;
}

function formatAmountHumanFixed(value: bigint, tokenDecimals: number, humanPlaces: number): string {
  const t = truncateToHumanDecimalPlaces(value, tokenDecimals, humanPlaces);
  const base = 10n ** BigInt(tokenDecimals);
  const whole = t / base;
  const remainder = t % base;
  const frac = remainder.toString().padStart(tokenDecimals, "0").slice(0, humanPlaces).padEnd(humanPlaces, "0");
  return humanPlaces > 0 ? `${whole.toString()}.${frac}` : whole.toString();
}

function isClosedStatus(status: string): boolean {
  const normalized = status.trim().toLowerCase();
  return normalized === "closed" || normalized === "archived" || normalized === "inactive";
}

function derivePositionKind(position: ApiPosition): PositionKind {
  if (isClosedStatus(position.status)) return "closed";
  const sync = parseSyncSnapshot(position.automation);
  if (sync.syncedAtMs === null) return "unsynced";
  if (sync.liquidity === null || sync.liquidity <= 0n) return "empty";
  return "active";
}

export function PositionDetailPage() {
  const { data: tokenMapByChain } = useAllRegistryTokens();
  const { data: registryNetworks } = useRegistryNetworks();
  const { id } = useParams();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const [position, setPosition] = useState<ApiPosition | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [priceQuoteInverted, setPriceQuoteInverted] = useState(false);
  const [usdCreditBalance, setUsdCreditBalance] = useState<string | null>(null);
  const [rebalanceModalOpen, setRebalanceModalOpen] = useState(false);
  const [rebalancePreview, setRebalancePreview] = useState<RebalancePreview | null>(null);
  const [rebalancePreviewLoading, setRebalancePreviewLoading] = useState(false);
  const [rebalancePreviewError, setRebalancePreviewError] = useState<string | null>(null);
  const [workerRebalanceActive, setWorkerRebalanceActive] = useState(false);

  const loadBilling = useCallback(async () => {
    const res = await apiFetch("/me");
    if (!res.ok) return;
    const me = (await res.json()) as { billing?: { usdCreditBalance: string } };
    setUsdCreditBalance(me.billing?.usdCreditBalance ?? null);
  }, []);

  const load = useCallback(async () => {
    if (!id) return;
    setLoadError(null);
    const res = await apiFetch(`/positions/${id}`);
    if (res.status === 404) {
      setPosition(null);
      setLoadError("not_found");
      return;
    }
    if (!res.ok) {
      setPosition(null);
      setLoadError(await readApiErrorBody(res));
      return;
    }
    const data = (await res.json()) as { position: ApiPosition };
    setPosition(data.position);
  }, [id]);

  useEffect(() => {
    void load();
    void loadBilling();
  }, [load, loadBilling]);

  useEffect(() => {
    const handler = () => {
      void load();
    };
    window.addEventListener(SESSION_READY_EVENT, handler);
    return () => window.removeEventListener(SESSION_READY_EVENT, handler);
  }, [load]);

  useEffect(() => {
    const handler = () => {
      if (id && isRebalanceInFlightForPosition(id)) return;
      void load();
      void loadBilling();
    };
    window.addEventListener(ME_SYNCED_EVENT, handler);
    return () => window.removeEventListener(ME_SYNCED_EVENT, handler);
  }, [load, loadBilling, id]);

  const pollRebalanceJobStatus = useCallback(async (): Promise<RebalancePollState> => {
    if (!id) return "done";
    const data = await fetchRebalanceJobStatus(id);
    if (!data) return "done";
    if (data.inFlight) return "in_flight";
    if (data.job?.status === "failed" || data.job?.status === "dead") {
      setActionMsg(formatRebalanceWorkerError(data.job.lastError, t));
      agentDebugLog({
        hypothesisId: "H6,H9,H10",
        location: "PositionDetailPage.tsx:pollRebalanceJobStatus",
        message: "rebalance job failed",
        data: {
          positionId: id,
          jobStatus: data.job?.status ?? null,
          lastError: data.job?.lastError ?? null,
          sagaStage: data.job?.sagaStage ?? null,
        },
      });
      return "failed";
    }
    agentDebugLog({
      hypothesisId: "H6,H9,H10",
      location: "PositionDetailPage.tsx:pollRebalanceJobStatus",
      message: "rebalance job settled",
      data: {
        positionId: id,
        jobStatus: data.job?.status ?? null,
        sagaStage: data.job?.sagaStage ?? null,
      },
    });
    return "done";
  }, [id, t]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void (async () => {
      const state =
        isRebalanceInFlightForPosition(id) ? "in_flight" : await pollRebalanceJobStatus();
      if (!cancelled && state === "in_flight") {
        setWorkerRebalanceActive(true);
        setRebalanceInFlight(id);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, pollRebalanceJobStatus]);

  useEffect(() => {
    if (!id || !workerRebalanceActive) return;
    let cancelled = false;
    const tick = async () => {
      const state = await pollRebalanceJobStatus();
      if (cancelled) return;
      if (state !== "in_flight") {
        setWorkerRebalanceActive(false);
        clearRebalanceInFlight(id);
        await load();
        if (state === "done") {
          setActionMsg(t("positions.rebalanceConfirm.workerDone"));
        } else if (state === "failed") {
          setActionMsg((prev) => prev ?? t("positions.rebalanceConfirm.workerFailed"));
        }
        return;
      }
      setTimeout(tick, 2500);
    };
    void tick();
    return () => {
      cancelled = true;
    };
  }, [id, workerRebalanceActive, pollRebalanceJobStatus, load, t]);

  const rebalanceAllowed = creditBalanceAllowsRebalance(usdCreditBalance);

  const settleWcPlatformFee = useCallback(
    async (operation: SettlePlatformFeeOperation, idempotencyKey: string): Promise<boolean> => {
      if (!id) return false;
      const settled = await settlePlatformFeeAfterTx(id, operation, idempotencyKey);
      if (!settled.ok) {
        const msg =
          settled.error === "insufficient_credit_for_rebalance"
            ? t("billing.insufficientCreditRebalance")
            : t("billing.settleFailed");
        setActionMsg(msg);
        return false;
      }
      setUsdCreditBalance(settled.usdCreditBalance);
      if (!isRebalanceInFlightForPosition(id)) {
        window.dispatchEvent(new Event(ME_SYNCED_EVENT));
      }
      return true;
    },
    [id, t],
  );

  const goBack = useCallback(() => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      navigate(-1);
      return;
    }
    navigate("/positions");
  }, [navigate]);

  const refreshAfterTx = useCallback(
    async (presumeMined: boolean, txLine: string) => {
      if (!id) return;
      const syncResult = await syncPositionWithRetry(id, { presumeMined });
      await load();
      if (!syncResult.ok) {
        setActionMsg(`${txLine}. ${t("positions.detail.syncAfterTxFailed")}`);
      } else {
        setActionMsg(txLine);
      }
    },
    [id, load, t],
  );

  async function collect() {
    if (!id) return;
    setBusy(true);
    setActionMsg(null);
    try {
      const prep = await apiFetch(`/positions/${id}/prepare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "collect" }),
      });
      if (!prep.ok) {
        setActionMsg(await readApiErrorBody(prep));
        return;
      }
      const plan = (await prep.json()) as PrepareRes;
      if (plan.mode === "wc") {
        if (plan.calls.length === 0) {
          setActionMsg(t("positions.detail.actionError"));
          return;
        }
        const call = plan.calls[0];
        const txHash = await sendWcTransaction(call);

        await apiFetch("/tx/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ txHash, chainId: call.chainId }),
        });
        if (!(await settleWcPlatformFee("collect", txHash))) return;
        const txLine = `${t("positions.detail.txSent")}: ${txHash}`;
        await refreshAfterTx(false, txLine);
        return;
      }
      const exec = await apiFetch(`/positions/${id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "collect" }),
      });
      if (!exec.ok) {
        setActionMsg(await readApiErrorBody(exec));
        return;
      }
      const out = (await exec.json()) as { txHash: string };
      await refreshAfterTx(false, `${t("positions.detail.txSent")}: ${out.txHash}`);
    } finally {
      setBusy(false);
    }
  }

  async function closePosition() {
    if (!id) return;
    setBusy(true);
    setActionMsg(null);
    try {
      const prep = await apiFetch(`/positions/${id}/prepare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "close" }),
      });
      if (!prep.ok) {
        setActionMsg(await readApiErrorBody(prep));
        return;
      }
      const plan = (await prep.json()) as PrepareRes;
      if (plan.mode === "wc") {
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
        if (!(await settleWcPlatformFee("close", lastHash))) return;
        await refreshAfterTx(false, `${t("positions.detail.txSent")}: ${lastHash}`);
        return;
      }

      const exec = await apiFetch(`/positions/${id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "close" }),
      });
      if (!exec.ok) {
        setActionMsg(await readApiErrorBody(exec));
        return;
      }
      const out = (await exec.json()) as { txHashes: string[] };
      const lastHash = out.txHashes[out.txHashes.length - 1] ?? "unknown";
      await refreshAfterTx(true, `${t("positions.detail.txSent")}: ${lastHash}`);
    } finally {
      setBusy(false);
    }
  }

  async function openRebalanceModal() {
    if (!id) return;
    setRebalanceModalOpen(true);
    setRebalancePreview(null);
    setRebalancePreviewError(null);
    setRebalancePreviewLoading(true);
    try {
      const res = await apiFetch(`/positions/${encodeURIComponent(id)}/rebalance/preview`, {
        method: "POST",
      });
      if (!res.ok) {
        const errBody = await readApiErrorBody(res);
        setRebalancePreviewError(
          res.status === 402 ? t("billing.insufficientCreditRebalance") : errBody,
        );
        return;
      }
      setRebalancePreview((await res.json()) as RebalancePreview);
    } catch (error) {
      setRebalancePreviewError(
        error instanceof Error && error.message ? error.message : t("errors.generic"),
      );
    } finally {
      setRebalancePreviewLoading(false);
    }
  }

  async function executeConfirmedRebalance() {
    if (!id || !rebalancePreview) return;
    setBusy(true);
    setActionMsg(null);
    setRebalanceInFlight(id);
    agentDebugLog({
      hypothesisId: "H6,H7,H8",
      location: "PositionDetailPage.tsx:executeConfirmedRebalance",
      message: "rebalance confirmed",
      data: {
        positionId: id,
        useWorkerQueue: rebalancePreview.useWorkerQueue,
        mode: rebalancePreview.mode,
        txCount: rebalancePreview.txCount,
      },
    });
    try {
      if (rebalancePreview.useWorkerQueue) {
        const enq = await apiFetch(`/positions/${encodeURIComponent(id)}/rebalance/enqueue`, {
          method: "POST",
        });
        if (!enq.ok) {
          const enqErr = await readApiErrorBody(enq);
          agentDebugLog({
            hypothesisId: "H6,H7",
            location: "PositionDetailPage.tsx:executeConfirmedRebalance",
            message: "rebalance enqueue failed",
            data: { positionId: id, status: enq.status, error: enqErr },
          });
          clearRebalanceInFlight(id);
          setActionMsg(enqErr);
          return;
        }
        const enqBody = (await enq.json()) as { jobId?: string; status?: string };
        agentDebugLog({
          hypothesisId: "H6,H10",
          location: "PositionDetailPage.tsx:executeConfirmedRebalance",
          message: "rebalance enqueued",
          data: { positionId: id, jobId: enqBody.jobId, status: enqBody.status },
        });
        setRebalanceModalOpen(false);
        setWorkerRebalanceActive(true);
        setActionMsg(t("positions.rebalanceConfirm.workerStarted"));
        return;
      }

      const start = await apiFetch(`/positions/${encodeURIComponent(id)}/rebalance/start`, {
        method: "POST",
      });
      if (!start.ok) {
        const startErr = await readApiErrorBody(start);
        agentDebugLog({
          hypothesisId: "H7,H8",
          location: "PositionDetailPage.tsx:executeConfirmedRebalance",
          message: "rebalance start failed",
          data: { positionId: id, status: start.status, error: startErr },
        });
        clearRebalanceInFlight(id);
        setActionMsg(startErr);
        return;
      }
      const plan = (await start.json()) as PrepareRes;
      setRebalanceModalOpen(false);

      if (plan.mode === "wc") {
        if (plan.calls.length === 0) {
          clearRebalanceInFlight(id);
          setActionMsg(t("positions.detail.actionError"));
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
        setRebalanceInFlight(id, lastHash !== "unknown" ? lastHash : undefined);
        if (!(await settleWcPlatformFee("rebalance", lastHash))) {
          return;
        }
        await refreshAfterTx(false, `${t("positions.detail.txSent")}: ${lastHash}`);
        clearRebalanceInFlight(id);
        return;
      }

      const exec = await apiFetch(`/positions/${id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "rebalance" }),
      });
      if (!exec.ok) {
        clearRebalanceInFlight(id);
        setActionMsg(await readApiErrorBody(exec));
        return;
      }
      const out = (await exec.json()) as { txHashes?: string[] };
      const txHashes = Array.isArray(out.txHashes) ? out.txHashes : [];
      const lastHash = txHashes[txHashes.length - 1] ?? "unknown";
      if (lastHash !== "unknown") setRebalanceInFlight(id, lastHash);
      await refreshAfterTx(true, `${t("positions.detail.txSent")}: ${lastHash}`);
      clearRebalanceInFlight(id);
    } catch (error) {
      clearRebalanceInFlight(id);
      const message = error instanceof Error && error.message ? error.message : t("errors.generic");
      agentDebugLog({
        hypothesisId: "H8,H9",
        location: "PositionDetailPage.tsx:executeConfirmedRebalance",
        message: "rebalance threw",
        data: { positionId: id, error: message },
      });
      setActionMsg(message);
    } finally {
      setBusy(false);
    }
  }

  if (loadError === "not_found") {
    return <p className="muted">{t("positions.detail.notFound")}</p>;
  }
  if (loadError) {
    return (
      <p className="muted">
        {t("positions.detail.loadError")}: {loadError}
      </p>
    );
  }
  if (!position) {
    return <p className="muted">{t("positions.detail.loadError")}</p>;
  }

  const kind = derivePositionKind(position);
  const kindLabel =
    kind === "active"
      ? t("positions.list.kindActive")
      : kind === "empty"
        ? t("positions.list.kindEmpty")
        : kind === "closed"
          ? t("positions.list.kindClosed")
          : t("positions.list.kindUnsynced");

  const sync = parseSyncSnapshot(position.automation);
  const token0Info = resolveToken(tokenMapByChain, position.chainId, sync.token0);
  const token1Info = resolveToken(tokenMapByChain, position.chainId, sync.token1);
  const symbolPair =
    token0Info.symbol && token1Info.symbol
      ? `${token0Info.symbol} / ${token1Info.symbol}`
      : null;
  const feeText = sync.fee !== null ? formatFeePercent(sync.fee) : t("positions.list.feeUnknown");
  const chainName =
    registryNetworks?.find((n) => n.chainId === position.chainId)?.name ??
    `${t("positions.list.chain")} ${position.chainId}`;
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
  const auto = parseAutoRebalanceSettings(position.automation);

  return (
    <div className="stack">
      <div className="row">
        <h2 style={{ margin: 0 }}>{t("positions.detail.title")}</h2>
        <button type="button" onClick={goBack}>
          Back
        </button>
      </div>
      <div className="card stack">
        <div className="position-title-line">
          <strong>NFT #{position.nftTokenId}</strong>
          <span className="pill">{t("positions.list.v3Badge")}</span>
          <span className={`pill pill-kind-${kind}`}>{kindLabel}</span>
          <PositionPerformanceBlock
            performance={position.performance}
            autoEnabled={auto.enabled}
          />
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
                    <span className="position-stat-usd" title={t("positions.list.usdApproxHint")}>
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
                    <span className="position-stat-usd" title={t("positions.list.usdApproxHint")}>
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
                quoteInverted={priceQuoteInverted}
                onToggleQuoteInverted={() => setPriceQuoteInverted((v) => !v)}
                autoRebalanceEnabled={auto.enabled}
                bufferTicks={
                  auto.bufferTicks ??
                  resolveSuggestedAutoRebalanceTicks(position.automation).bufferTicks
                }
                bufferInsideEnabled={auto.bufferInsideEnabled}
                poolTick={sync.poolTick}
              />
            ) : null}
          </div>
        ) : null}
        {position.label ? <div>{position.label}</div> : null}
        <PositionChainSection automation={position.automation} performance={position.performance} />
        {workerRebalanceActive || position.rebalanceInFlight ? (
          <p className="muted billing-insufficient-hint">{t("positions.rebalanceConfirm.inProgressBanner")}</p>
        ) : null}
        {kind !== "empty" && kind !== "closed" ? (
          <div className="position-manual-row">
            <button
              type="button"
              disabled={busy || !rebalanceAllowed || workerRebalanceActive || Boolean(position.rebalanceInFlight)}
              title={
                rebalanceAllowed
                  ? t("positions.list.manualRebalanceHint")
                  : t("billing.insufficientCreditRebalance")
              }
              onClick={() => void openRebalanceModal()}
            >
              {t("positions.list.manualRebalance")}
            </button>
            {!rebalanceAllowed ? (
              <p className="muted billing-insufficient-hint">
                {t("billing.insufficientCreditRebalance")}{" "}
                <Link to="/billing">{t("header.topUpButton")}</Link>
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="row">
        <button type="button" className="primary" disabled={busy} onClick={() => void collect()}>
          {t("positions.detail.collect")}
        </button>
        <button type="button" disabled={busy} onClick={() => void closePosition()}>
          {t("positions.detail.close")}
        </button>
      </div>
      {actionMsg && <p className="muted">{actionMsg}</p>}
      <ManualRebalanceConfirmModal
        open={rebalanceModalOpen}
        preview={rebalancePreview}
        loading={rebalancePreviewLoading}
        error={rebalancePreviewError}
        busy={busy}
        onConfirm={() => void executeConfirmedRebalance()}
        onCancel={() => {
          if (busy) return;
          setRebalanceModalOpen(false);
          setRebalancePreviewError(null);
        }}
      />
    </div>
  );
}
