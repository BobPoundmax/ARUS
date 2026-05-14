import { CHAIN_REGISTRY, TOKENS_BY_CHAIN } from "@arus/contracts";
import { priceDisplayAtTick } from "@arus/domain";
import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { apiFetch, ME_SYNCED_EVENT, readApiErrorBody, SESSION_READY_EVENT } from "../lib/api";
import { formatUsdApproxFromAmounts } from "../lib/positionUsd";
import { syncPositionWithRetry } from "../lib/positionSync";
import { sendWcTransaction } from "../lib/walletconnect";
import { ChainIcon } from "../components/ChainIcon";
import { TokenWithChainBadge } from "../components/TokenWithChainBadge";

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
  };
}

function formatFeePercent(fee: number): string {
  const percent = fee / 10_000;
  return `${percent.toFixed(4).replace(/\.?0+$/, "")}%`;
}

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

function formatPriceAmountString(valueStr: string, language: string): string {
  const n = Number(valueStr);
  if (!Number.isFinite(n)) return valueStr;
  const loc = language.toLowerCase().startsWith("ru") ? "ru-RU" : "en-US";
  const abs = Math.abs(n);
  const maxFrac = abs >= 1000 ? 2 : abs >= 1 ? 5 : 8;
  return new Intl.NumberFormat(loc, { maximumFractionDigits: maxFrac }).format(n);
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
  const { id } = useParams();
  const navigate = useNavigate();
  const { t, i18n } = useTranslation();
  const [position, setPosition] = useState<ApiPosition | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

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
  }, [load]);

  useEffect(() => {
    const handler = () => {
      void load();
    };
    window.addEventListener(SESSION_READY_EVENT, handler);
    return () => window.removeEventListener(SESSION_READY_EVENT, handler);
  }, [load]);

  useEffect(() => {
    const handler = () => {
      void load();
    };
    window.addEventListener(ME_SYNCED_EVENT, handler);
    return () => window.removeEventListener(ME_SYNCED_EVENT, handler);
  }, [load]);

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
  const token0Info = resolveToken(position.chainId, sync.token0);
  const token1Info = resolveToken(position.chainId, sync.token1);
  const symbolPair =
    token0Info.symbol && token1Info.symbol
      ? `${token0Info.symbol} / ${token1Info.symbol}`
      : null;
  const feeText = sync.fee !== null ? formatFeePercent(sync.fee) : t("positions.list.feeUnknown");
  const chainName = CHAIN_REGISTRY[String(position.chainId)]?.name ?? `${t("positions.list.chain")} ${position.chainId}`;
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
        </div>
        <div className="position-summary muted">
          <span className="position-summary-item position-summary-inline">
            <span className="position-summary-chain">
              <ChainIcon chainId={position.chainId} size={18} />
              <span>{chainName}</span>
            </span>
          </span>
          {symbolPair && sym0 && sym1 ? (
            <span className="position-summary-item position-summary-inline">
              <span className="position-pair-icons">
                <TokenWithChainBadge chainId={position.chainId} symbol={sym0} size={22} />
                <span className="position-pair-icons__sep">/</span>
                <TokenWithChainBadge chainId={position.chainId} symbol={sym1} size={22} />
              </span>
              <span>{symbolPair}</span>
            </span>
          ) : (
            <span className="position-summary-item">{t("positions.list.pairUnknown")}</span>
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
            {showRange && minPrice && maxPrice ? (
              <>
                <div className="position-stat-row">
                  <span className="position-stat-label">
                    {t("positions.list.rangeMin")}
                  </span>
                  <span className="position-stat-value muted">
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
                  <span className="position-stat-value muted">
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
        {position.label ? <div>{position.label}</div> : null}
        <div>
          <span className="muted">{t("positions.detail.nft")}: </span>
          <strong>{position.nftTokenId}</strong>
        </div>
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
    </div>
  );
}
