import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { FeeTier, TokenSymbol } from "@arus/contracts";
import {
  getTokenBySymbolFromList,
  useRegistryTokens,
  type RegistryToken,
} from "../hooks/useRegistry";
import {
  clampAutoRebalanceBufferSettings,
  getAmountsForLiquidity,
  getLiquidityForAmounts,
  getSqrtRatioAtTick,
  MAX_TICK,
  MIN_TICK,
  resolveSuggestedAutoRebalanceTicks,
} from "@arus/domain";
import { apiFetch, ME_SYNCED_EVENT, readApiErrorBody, SESSION_READY_EVENT } from "../lib/api";
import { buildNextAutomation, parseAutomationSettingsDraft } from "../lib/positionAutomation";
import { sendWcTransactionBatchAndWait } from "../lib/walletconnect";

const UINT256_MAX = (1n << 256n) - 1n;

/** Uniswap v3 requires token0 < token1 (lowercase hex). */
function sortTokensLowercase(a: `0x${string}`, b: `0x${string}`): [`0x${string}`, `0x${string}`] {
  return a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
}

function tokenDisplayLabel(info: RegistryToken): string {
  return info.uiLabel ?? info.symbol;
}

function formatWeiToDecimal(wei: bigint, decimals: number): string {
  const neg = wei < 0n;
  let w = neg ? -wei : wei;
  const base = 10n ** BigInt(decimals);
  const whole = w / base;
  const frac = w % base;
  if (frac === 0n) return `${neg ? "-" : ""}${whole.toString()}`;
  let fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}.${fracStr}`;
}

/** Shorter UI for shortfall lines (trim noise from wei diffs). */
function formatShortfallWei(wei: bigint, decimals: number, maxFrac = 8): string {
  const raw = formatWeiToDecimal(wei, decimals);
  const neg = raw.startsWith("-");
  const s = neg ? raw.slice(1) : raw;
  const [w, frac = ""] = s.split(".");
  if (!frac) return neg ? `-${w}` : w;
  let f = frac.replace(/0+$/, "");
  if (f.length > maxFrac) f = f.slice(0, maxFrac).replace(/0+$/, "");
  if (f.length === 0) return neg ? `-${w}` : w;
  return neg ? `-${w}.${f}` : `${w}.${f}`;
}

/** Human decimal string → wei; rejects negatives and invalid characters. */
function parseDecimalToWei(s: string, decimals: number): bigint | null {
  const trimmed = s.trim().replace(/,/g, ".");
  if (trimmed === "" || trimmed === ".") return 0n;
  if (trimmed.startsWith("-")) return null;
  const parts = trimmed.split(".");
  let whole = parts[0] ?? "";
  const fracRaw = parts[1] ?? "";
  if (whole === "" && fracRaw === "") return 0n;
  if (whole === "") whole = "0";
  if (!/^\d+$/.test(whole)) return null;
  if (fracRaw !== "" && !/^\d+$/.test(fracRaw)) return null;
  let frac = fracRaw.slice(0, decimals);
  if (frac.length < decimals) frac = frac.padEnd(decimals, "0");
  return BigInt(whole + frac);
}

type PoolStateApi = {
  sqrtPriceX96: string;
  currentTick: number;
  tickSpacing: number;
};

type BalancesApi = {
  token0: `0x${string}`;
  token1: `0x${string}`;
  balance0: string;
  balance1: string;
};

type MintedPositionRow = {
  id: string;
  nftTokenId: string;
  automation?: Record<string, unknown> | null;
};

type DiscoverMintResponse = {
  mintedNftTokenId?: string | null;
  importedPositionId?: string | null;
  positionsInserted?: number;
  positionsReopened?: number;
};

const MINT_DISCOVER_RETRY_DELAYS_MS = [1000, 1500, 2000, 2500, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000];

async function fetchPositionById(positionId: string): Promise<MintedPositionRow | null> {
  const res = await apiFetch(`/positions/${positionId}`);
  if (!res.ok) return null;
  const data = (await res.json()) as { position?: MintedPositionRow };
  return data.position ?? null;
}

async function importMintedPositionWithRetry(params: {
  chainId: number;
  address: string;
  lastMintTxHash: string;
  nftTokenIdsBefore: Set<string>;
  bufferTicks?: number;
}): Promise<MintedPositionRow | null> {
  for (let attempt = 0; attempt < MINT_DISCOVER_RETRY_DELAYS_MS.length; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, MINT_DISCOVER_RETRY_DELAYS_MS[attempt]));
    }
    const disc = await apiFetch("/positions/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId: params.chainId,
        address: params.address,
        lastMintTxHash: params.lastMintTxHash,
        fastMintImport: true,
        ...(params.bufferTicks !== undefined
          ? { mintAutomationDefaults: { bufferTicks: params.bufferTicks } }
          : {}),
      }),
    });
    if (!disc.ok) continue;
    const data = (await disc.json()) as DiscoverMintResponse;
    if (data.importedPositionId) {
      const imported = await fetchPositionById(data.importedPositionId);
      if (imported) return imported;
    }
    const fallback = await findNewlyDiscoveredPosition(params.chainId, params.nftTokenIdsBefore);
    if (fallback) return fallback;
  }
  return null;
}

async function patchPositionAutomation(
  position: MintedPositionRow,
  patch: Parameters<typeof buildNextAutomation>[1],
): Promise<MintedPositionRow> {
  const nextAutomation = buildNextAutomation(position.automation, patch);
  const res = await apiFetch(`/positions/${position.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ automation: nextAutomation }),
  });
  if (!res.ok) {
    throw new Error(await readApiErrorBody(res));
  }
  const data = (await res.json()) as { position?: MintedPositionRow };
  return {
    ...position,
    automation: data.position?.automation ?? nextAutomation,
  };
}

async function persistMintAutomationSettings(
  position: MintedPositionRow,
  settings: {
    bufferTicks: number;
    bufferInsideEnabled: boolean;
    reinvestEnabled: boolean;
    reinvestThresholdPct: number;
    ticksBelowPrice: number;
    ticksAbovePrice: number;
  },
): Promise<{ reinvestError?: string }> {
  const clamped = clampAutoRebalanceBufferSettings({
    bufferTicks: settings.bufferTicks,
    bufferInsideEnabled: settings.bufferInsideEnabled,
    ticksBelowPrice: settings.ticksBelowPrice,
    ticksAbovePrice: settings.ticksAbovePrice,
  });
  let current = await patchPositionAutomation(position, {
    bufferTicks: clamped.bufferTicks,
    bufferInsideEnabled: settings.bufferInsideEnabled,
    ticksBelowPrice: settings.ticksBelowPrice,
    ticksAbovePrice: settings.ticksAbovePrice,
    reinvestEnabled: false,
    reinvestThresholdPct: settings.reinvestThresholdPct,
  });

  if (!settings.reinvestEnabled) {
    return {};
  }

  try {
    await patchPositionAutomation(current, {
      enabled: true,
      reinvestEnabled: true,
      reinvestThresholdPct: settings.reinvestThresholdPct,
    });
    return {};
  } catch (e) {
    return { reinvestError: e instanceof Error ? e.message : String(e) };
  }
}

async function fetchPositionNftTokenIds(chainId: number): Promise<Set<string>> {
  const res = await apiFetch(`/positions?chainId=${chainId}`);
  if (!res.ok) return new Set();
  const data = (await res.json()) as { positions?: Array<{ nftTokenId: string }> };
  return new Set((data.positions ?? []).map((p) => p.nftTokenId));
}

async function findNewlyDiscoveredPosition(
  chainId: number,
  nftTokenIdsBefore: Set<string>,
): Promise<MintedPositionRow | null> {
  const res = await apiFetch(`/positions?chainId=${chainId}`);
  if (!res.ok) return null;
  const data = (await res.json()) as { positions?: MintedPositionRow[] };
  return (data.positions ?? []).find((p) => !nftTokenIdsBefore.has(p.nftTokenId)) ?? null;
}

function mapSortedBalancesToAB(
  tokenA: RegistryToken,
  _tokenB: RegistryToken,
  api: BalancesApi,
): { balanceAWei: bigint; balanceBWei: bigint } {
  const aIsToken0 = tokenA.address.toLowerCase() === api.token0.toLowerCase();
  return {
    balanceAWei: BigInt(aIsToken0 ? api.balance0 : api.balance1),
    balanceBWei: BigInt(aIsToken0 ? api.balance1 : api.balance0),
  };
}

/**
 * Given a fixed desired amount on side A or B (in wei), returns the paired token's wei for the
 * same v3 liquidity at the current pool price and tick range (same math as MAX, without balance cap).
 */
function computeCounterpartyWeiForRange(
  side: "A" | "B",
  weiFixed: bigint,
  tokenAInfo: RegistryToken,
  tokenBInfo: RegistryToken,
  tickLower: number,
  tickUpper: number,
  sqrtPriceX96: bigint,
): bigint | null {
  if (weiFixed < 0n) return null;
  const sqrtP = sqrtPriceX96;
  const sqrtL = getSqrtRatioAtTick(tickLower);
  const sqrtU = getSqrtRatioAtTick(tickUpper);
  const [token0] = sortTokensLowercase(tokenAInfo.address, tokenBInfo.address);
  const aIsToken0 = token0.toLowerCase() === tokenAInfo.address.toLowerCase();

  if (side === "A") {
    const amount0Desired = aIsToken0 ? weiFixed : UINT256_MAX;
    const amount1Desired = aIsToken0 ? UINT256_MAX : weiFixed;
    const L = getLiquidityForAmounts(sqrtP, sqrtL, sqrtU, amount0Desired, amount1Desired);
    const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, L);
    return aIsToken0 ? amount1 : amount0;
  }
  const amount0Desired = aIsToken0 ? UINT256_MAX : weiFixed;
  const amount1Desired = aIsToken0 ? weiFixed : UINT256_MAX;
  const L = getLiquidityForAmounts(sqrtP, sqrtL, sqrtU, amount0Desired, amount1Desired);
  const { amount0, amount1 } = getAmountsForLiquidity(sqrtP, tickLower, tickUpper, L);
  return aIsToken0 ? amount0 : amount1;
}

/** Same shape passed to `submitSwap` / `/positions/mint/prepare` (exact_in). */
type PreMintSwapPlan = {
  swapMode: "exact_in";
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  swapInWei: bigint;
  plannedWeiA: bigint;
  plannedWeiB: bigint;
  tokenInSymbol: string;
  tokenOutSymbol: string;
  tokenInDecimals: number;
};

type PreMintSwapPlanApiResponse = {
  swap: null | {
    tokenIn: `0x${string}`;
    tokenOut: `0x${string}`;
    amountIn: string;
    tokenInIsToken0: boolean;
    quotedAmountOut: string;
  };
  mintPreview: {
    amount0Desired: string;
    amount1Desired: string;
    liquidity: string;
  };
  postSwapBalances: { balance0: string; balance1: string };
};

type FullWalletPreview = {
  mintWeiA: bigint;
  mintWeiB: bigint;
  swapPlan: PreMintSwapPlan | null;
  postSwapBalances?: { balance0: string; balance1: string };
};

function postSwapBalancesToApi(
  post: { balance0: string; balance1: string },
  current: BalancesApi,
): BalancesApi {
  return { token0: current.token0, token1: current.token1, balance0: post.balance0, balance1: post.balance1 };
}

const Q192_SPOT = 1n << 192n;

function rationalToTrimmedDecimalString(num: bigint, den: bigint, maxFracDigits: number): string | null {
  if (den === 0n) return null;
  const negative = num < 0n;
  let n = negative ? -num : num;
  const d = den;
  let whole = n / d;
  let rem = n % d;
  if (rem === 0n) return `${negative ? "-" : ""}${whole.toString()}`;
  let frac = "";
  let i = 0;
  while (rem > 0n && i < maxFracDigits) {
    rem *= 10n;
    const digit = rem / d;
    frac += digit.toString();
    rem %= d;
    i += 1;
  }
  frac = frac.replace(/0+$/, "");
  if (frac.length === 0) return `${negative ? "-" : ""}${whole.toString()}`;
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`;
}

/** Human tokenB per tokenA from slot0 sqrtPriceX96 (token0 < token1 by address). */
function spotBPerAFromSqrtX96(
  sqrtPriceX96: bigint,
  dec0: number,
  dec1: number,
  tokenAIsToken0: boolean,
): { num: bigint; den: bigint } | null {
  if (sqrtPriceX96 <= 0n) return null;
  const human1Per0Num = sqrtPriceX96 * sqrtPriceX96 * 10n ** BigInt(dec0);
  const human1Per0Den = Q192_SPOT * 10n ** BigInt(dec1);
  if (human1Per0Den === 0n) return null;
  if (tokenAIsToken0) return { num: human1Per0Num, den: human1Per0Den };
  return { num: human1Per0Den, den: human1Per0Num };
}

export function PositionNewPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const [busy, setBusy] = useState(false);
  const [submitPhase, setSubmitPhase] = useState<"confirming" | "importing" | "saving" | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const [meChainId, setMeChainId] = useState<number>(8453);
  const [executorAddress, setExecutorAddress] = useState<string | null>(null);

  const { data: registryTokens } = useRegistryTokens(meChainId);
  const chainTokens = useMemo<RegistryToken[]>(() => registryTokens ?? [], [registryTokens]);

  const [tokenASymbol, setTokenASymbol] = useState<TokenSymbol | "">("");
  const [tokenBSymbol, setTokenBSymbol] = useState<TokenSymbol | "">("");
  const [fee, setFee] = useState<FeeTier | null>(null);
  const [availableFees, setAvailableFees] = useState<FeeTier[]>([]);
  const [feesLoading, setFeesLoading] = useState(false);
  const [feesError, setFeesError] = useState<string | null>(null);

  const [offsetDown, setOffsetDown] = useState(300);
  const [offsetUp, setOffsetUp] = useState(300);

  const [bufferTicks, setBufferTicks] = useState("25");
  const [bufferInsideEnabled, setBufferInsideEnabled] = useState(false);
  const [reinvestEnabled, setReinvestEnabled] = useState(false);
  const [reinvestThresholdPct, setReinvestThresholdPct] = useState("1");

  const [poolState, setPoolState] = useState<PoolStateApi | null>(null);
  const [poolStateLoading, setPoolStateLoading] = useState(false);
  const [poolStateError, setPoolStateError] = useState<string | null>(null);

  const [balancesApi, setBalancesApi] = useState<BalancesApi | null>(null);

  const [amountADesired, setAmountADesired] = useState<string>("0");
  const [amountBDesired, setAmountBDesired] = useState<string>("0");
  /** Which side the user last edited; drives proportional fill of the other side (independent of balance). */
  const [amountLead, setAmountLead] = useState<"A" | "B" | null>(null);
  const amountSyncIgnoreRef = useRef(false);
  const amountAMin = "0";
  const amountBMin = "0";
  const SWAP_SLIPPAGE_BPS = 50;

  const [priceQuoteInverted, setPriceQuoteInverted] = useState(false);
  const [fullWalletPreview, setFullWalletPreview] = useState<FullWalletPreview | null>(null);
  const [fullWalletLoading, setFullWalletLoading] = useState(false);

  const tokenBOptions = useMemo<RegistryToken[]>(
    () => chainTokens.filter((token) => token.symbol !== tokenASymbol),
    [chainTokens, tokenASymbol],
  );

  const tokenAInfo = tokenASymbol ? getTokenBySymbolFromList(registryTokens, tokenASymbol) : null;
  const tokenBInfo = tokenBSymbol ? getTokenBySymbolFromList(registryTokens, tokenBSymbol) : null;

  useEffect(() => {
    if (tokenASymbol && !chainTokens.some((token) => token.symbol === tokenASymbol)) {
      setTokenASymbol("");
    }
    if (tokenBSymbol && !chainTokens.some((token) => token.symbol === tokenBSymbol)) {
      setTokenBSymbol("");
    }
  }, [chainTokens, tokenASymbol, tokenBSymbol]);

  useEffect(() => {
    if (tokenBSymbol && tokenBSymbol === tokenASymbol) {
      setTokenBSymbol("");
    }
  }, [tokenASymbol, tokenBSymbol]);

  useEffect(() => {
    if (!tokenASymbol || !tokenBSymbol || tokenASymbol === tokenBSymbol) {
      setAvailableFees([]);
      setFeesError(null);
      setFeesLoading(false);
      return;
    }

    setFeesLoading(true);
    setFeesError(null);
    setAvailableFees([]);

    const ac = new AbortController();

    (async () => {
      const qs = new URLSearchParams({
        chainId: String(meChainId),
        tokenA: tokenASymbol,
        tokenB: tokenBSymbol,
      });
      try {
        const res = await apiFetch(`/positions/available-fees?${qs.toString()}`, { signal: ac.signal });
        if (!res.ok) {
          if (!ac.signal.aborted) {
            setFeesError(await readApiErrorBody(res));
            setAvailableFees([]);
          }
          return;
        }
        const data = (await res.json()) as { fees: number[] };
        const tiers = data.fees.filter((f): f is FeeTier =>
          f === 100 || f === 500 || f === 3000 || f === 10000,
        );
        if (!ac.signal.aborted) {
          setAvailableFees(tiers);
          setFeesError(null);
        }
      } catch (e) {
        if (!ac.signal.aborted) {
          setFeesError(e instanceof Error ? e.message : String(e));
          setAvailableFees([]);
        }
      } finally {
        if (!ac.signal.aborted) setFeesLoading(false);
      }
    })();

    return () => ac.abort();
  }, [meChainId, tokenASymbol, tokenBSymbol]);

  useEffect(() => {
    setPriceQuoteInverted(false);
  }, [meChainId, tokenASymbol, tokenBSymbol, fee]);

  useEffect(() => {
    setAmountLead(null);
    setAmountADesired("0");
    setAmountBDesired("0");
    setFullWalletPreview(null);
  }, [meChainId, tokenASymbol, tokenBSymbol, fee]);


  useEffect(() => {
    if (fee !== null && !availableFees.includes(fee)) {
      setFee(availableFees[0] ?? null);
    } else if (fee === null && availableFees.length > 0) {
      setFee(availableFees[0]);
    }
  }, [availableFees, fee]);

  const pairUnsupported =
    Boolean(tokenASymbol && tokenBSymbol) &&
    !feesLoading &&
    !feesError &&
    availableFees.length === 0;

  const derivedTicks = useMemo(() => {
    if (!poolState) return null;
    const { currentTick, tickSpacing } = poolState;
    if (!Number.isFinite(tickSpacing) || tickSpacing <= 0) return null;
    let tickLower = Math.floor((currentTick - offsetDown) / tickSpacing) * tickSpacing;
    let tickUpper = Math.ceil((currentTick + offsetUp) / tickSpacing) * tickSpacing;
    tickLower = Math.min(MAX_TICK, Math.max(MIN_TICK, tickLower));
    tickUpper = Math.min(MAX_TICK, Math.max(MIN_TICK, tickUpper));
    if (tickUpper <= tickLower) {
      tickUpper = Math.min(MAX_TICK, tickLower + tickSpacing);
    }
    if (tickUpper <= tickLower) return null;
    return { tickLower, tickUpper };
  }, [poolState, offsetDown, offsetUp]);

  useEffect(() => {
    setFullWalletPreview(null);
  }, [offsetDown, offsetUp, poolState?.sqrtPriceX96, derivedTicks?.tickLower, derivedTicks?.tickUpper]);

  useEffect(() => {
    if (!tokenASymbol || !tokenBSymbol || fee === null || pairUnsupported) {
      setPoolState(null);
      setPoolStateError(null);
      setBalancesApi(null);
      return;
    }

    setOffsetDown(300);
    setOffsetUp(300);
    setPoolStateLoading(true);
    setPoolStateError(null);
    setPoolState(null);
    setBalancesApi(null);

    const ac = new AbortController();

    (async () => {
      const qsPool = new URLSearchParams({
        chainId: String(meChainId),
        tokenA: tokenASymbol,
        tokenB: tokenBSymbol,
        fee: String(fee),
      });
      const qsBal = new URLSearchParams({
        chainId: String(meChainId),
        tokenA: tokenASymbol,
        tokenB: tokenBSymbol,
      });

      try {
        const [resPool, resBal] = await Promise.all([
          apiFetch(`/positions/pool-state?${qsPool.toString()}`, { signal: ac.signal }),
          apiFetch(`/wallet/erc20-balances?${qsBal.toString()}`, { signal: ac.signal }),
        ]);

        if (ac.signal.aborted) return;

        if (!resPool.ok) {
          setPoolStateError(await readApiErrorBody(resPool));
          setPoolStateLoading(false);
          return;
        }
        const poolJson = (await resPool.json()) as PoolStateApi;
        setPoolState(poolJson);

        if (resBal.ok) {
          const balJson = (await resBal.json()) as BalancesApi;
          setBalancesApi(balJson);
        } else {
          setBalancesApi(null);
        }
      } catch (e) {
        if (ac.signal.aborted) return;
        setPoolStateError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!ac.signal.aborted) setPoolStateLoading(false);
      }
    })();

    return () => ac.abort();
  }, [meChainId, tokenASymbol, tokenBSymbol, fee, pairUnsupported]);

  const loadMe = useCallback(async () => {
    setActionMsg(null);
    const res = await apiFetch("/me");
    if (!res.ok) {
      setExecutorAddress(null);
      return;
    }
    const data = (await res.json()) as {
      wallet: { executorAddress: string } | null;
      profile?: { uiDefaultChainId?: number } | null;
    };
    setMeChainId(data.profile?.uiDefaultChainId ?? 8453);
    setExecutorAddress(data.wallet?.executorAddress ?? null);
  }, []);

  const goBack = useCallback(() => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      navigate(-1);
      return;
    }
    navigate("/positions");
  }, [navigate]);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  useEffect(() => {
    const handler = () => {
      void loadMe();
    };
    window.addEventListener(SESSION_READY_EVENT, handler);
    window.addEventListener(ME_SYNCED_EVENT, handler);
    return () => {
      window.removeEventListener(SESSION_READY_EVENT, handler);
      window.removeEventListener(ME_SYNCED_EVENT, handler);
    };
  }, [loadMe]);

  const deficitLines = useMemo(() => {
    if (!tokenAInfo || !tokenBInfo || !balancesApi) {
      return { parseOk: false, shortA: null as bigint | null, shortB: null as bigint | null };
    }
    const { balanceAWei, balanceBWei } = mapSortedBalancesToAB(tokenAInfo, tokenBInfo, balancesApi);
    const reqA = parseDecimalToWei(amountADesired, tokenAInfo.decimals);
    const reqB = parseDecimalToWei(amountBDesired, tokenBInfo.decimals);
    if (reqA === null || reqB === null) {
      return { parseOk: false, shortA: null, shortB: null };
    }
    const shortA = reqA > balanceAWei ? reqA - balanceAWei : null;
    const shortB = reqB > balanceBWei ? reqB - balanceBWei : null;
    return { parseOk: true, shortA, shortB };
  }, [amountADesired, amountBDesired, balancesApi, tokenAInfo, tokenBInfo]);

  /**
   * Pre-mint swap: spend a fraction of the wallet balance of the token we sell.
   * — Short token A (buy A): sell B; fraction = offsetDown / (offsetDown + offsetUp).
   * — Short token B (buy B): sell A; fraction = offsetUp / (offsetDown + offsetUp).
   * Equal offsets ⇒ 50%; 100/50 ⇒ 100/150 vs 50/150 depending on which side is short.
   */
  const autoSwap = useMemo(() => {
    if (!tokenAInfo || !tokenBInfo || !deficitLines.parseOk || !balancesApi || !derivedTicks || !poolState) {
      return null;
    }
    const shortA = deficitLines.shortA;
    const shortB = deficitLines.shortB;
    const sqrtP = BigInt(poolState.sqrtPriceX96);
    const { tickLower, tickUpper } = derivedTicks;
    const { balanceAWei, balanceBWei } = mapSortedBalancesToAB(tokenAInfo, tokenBInfo, balancesApi);

    const od = Math.max(0, Math.floor(offsetDown));
    const ou = Math.max(0, Math.floor(offsetUp));
    const denom = od + ou;
    if (denom <= 0) return null;

    const pctOfBalanceSold = (numerator: number) => {
      const x = (numerator * 100) / denom;
      return Math.abs(x - Math.round(x)) < 1e-6 ? String(Math.round(x)) : x.toFixed(1);
    };

    if (shortA !== null && shortA > 0n) {
      const swapInWei = (balanceBWei * BigInt(od)) / BigInt(denom);
      if (swapInWei <= 0n) return null;
      const weiB_mint = balanceBWei - swapInWei;
      const pairedA = computeCounterpartyWeiForRange("B", weiB_mint, tokenAInfo, tokenBInfo, tickLower, tickUpper, sqrtP);
      if (pairedA === null || pairedA <= 0n) return null;
      return {
        swapMode: "exact_in" as const,
        tokenIn: tokenBInfo.address,
        tokenOut: tokenAInfo.address,
        swapInWei,
        plannedWeiA: pairedA,
        plannedWeiB: weiB_mint,
        tokenInSymbol: tokenDisplayLabel(tokenBInfo),
        tokenOutSymbol: tokenDisplayLabel(tokenAInfo),
        tokenInDecimals: tokenBInfo.decimals,
        sellPercentOfWalletIn: pctOfBalanceSold(od),
        swapFractionLine: `${od}/(${od}+${ou})`,
      };
    }
    if (shortB !== null && shortB > 0n) {
      const swapInWei = (balanceAWei * BigInt(ou)) / BigInt(denom);
      if (swapInWei <= 0n) return null;
      const weiA_mint = balanceAWei - swapInWei;
      const pairedB = computeCounterpartyWeiForRange("A", weiA_mint, tokenAInfo, tokenBInfo, tickLower, tickUpper, sqrtP);
      if (pairedB === null || pairedB <= 0n) return null;
      return {
        swapMode: "exact_in" as const,
        tokenIn: tokenAInfo.address,
        tokenOut: tokenBInfo.address,
        swapInWei,
        plannedWeiA: weiA_mint,
        plannedWeiB: pairedB,
        tokenInSymbol: tokenDisplayLabel(tokenAInfo),
        tokenOutSymbol: tokenDisplayLabel(tokenBInfo),
        tokenInDecimals: tokenAInfo.decimals,
        sellPercentOfWalletIn: pctOfBalanceSold(ou),
        swapFractionLine: `${ou}/(${od}+${ou})`,
      };
    }
    return null;
  }, [tokenAInfo, tokenBInfo, deficitLines, balancesApi, derivedTicks, poolState, offsetDown, offsetUp]);

  /** Floored tick offsets as strings for `swapHintProportional` (deficit-path UX). */
  const swapHintTickOffsets = useMemo(
    () => ({
      offsetBelow: String(Math.max(0, Math.floor(offsetDown))),
      offsetAbove: String(Math.max(0, Math.floor(offsetUp))),
    }),
    [offsetDown, offsetUp],
  );

  useEffect(() => {
    if (!tokenAInfo || !tokenBInfo || !derivedTicks || !poolState) return;
    if (amountLead === null) return;
    if (amountSyncIgnoreRef.current) {
      amountSyncIgnoreRef.current = false;
      return;
    }

    const sqrtP = BigInt(poolState.sqrtPriceX96);
    const { tickLower, tickUpper } = derivedTicks;

    if (amountLead === "A") {
      const weiA = parseDecimalToWei(amountADesired, tokenAInfo.decimals);
      if (weiA === null) return;
      const other = computeCounterpartyWeiForRange("A", weiA, tokenAInfo, tokenBInfo, tickLower, tickUpper, sqrtP);
      if (other === null) return;
      const nextB = formatWeiToDecimal(other, tokenBInfo.decimals);
      if (nextB === amountBDesired) return;
      amountSyncIgnoreRef.current = true;
      setAmountBDesired(nextB);
      return;
    }

    const weiB = parseDecimalToWei(amountBDesired, tokenBInfo.decimals);
    if (weiB === null) return;
    const other = computeCounterpartyWeiForRange("B", weiB, tokenAInfo, tokenBInfo, tickLower, tickUpper, sqrtP);
    if (other === null) return;
    const nextA = formatWeiToDecimal(other, tokenAInfo.decimals);
    if (nextA === amountADesired) return;
    amountSyncIgnoreRef.current = true;
    setAmountADesired(nextA);
  }, [amountLead, amountADesired, amountBDesired, tokenAInfo, tokenBInfo, derivedTicks, poolState]);

  async function applyMax(side: "A" | "B") {
    const balances = await refreshPairBalances({ maxAttempts: 3, intervalMs: 1_000 });
    if (!tokenAInfo || !tokenBInfo || !derivedTicks || !poolState || !balances) return;
    const { balanceAWei, balanceBWei } = mapSortedBalancesToAB(tokenAInfo, tokenBInfo, balances);
    const sqrtP = BigInt(poolState.sqrtPriceX96);
    const { tickLower, tickUpper } = derivedTicks;

    let amountA = "";
    let amountB = "";
    if (side === "A") {
      const bWei = computeCounterpartyWeiForRange("A", balanceAWei, tokenAInfo, tokenBInfo, tickLower, tickUpper, sqrtP);
      if (bWei === null) return;
      amountSyncIgnoreRef.current = true;
      setAmountLead("A");
      amountA = formatWeiToDecimal(balanceAWei, tokenAInfo.decimals);
      amountB = formatWeiToDecimal(bWei, tokenBInfo.decimals);
      setAmountADesired(amountA);
      setAmountBDesired(amountB);
    } else {
      const aWei = computeCounterpartyWeiForRange("B", balanceBWei, tokenAInfo, tokenBInfo, tickLower, tickUpper, sqrtP);
      if (aWei === null) return;
      amountSyncIgnoreRef.current = true;
      setAmountLead("B");
      amountB = formatWeiToDecimal(balanceBWei, tokenBInfo.decimals);
      amountA = formatWeiToDecimal(aWei, tokenAInfo.decimals);
      setAmountBDesired(amountB);
      setAmountADesired(amountA);
    }
  }

  async function runPlanCalls(
    plan:
      | {
          mode: "wc";
          chainId: number;
          calls: Array<{ chainId: number; to: string; data: string; value: string }>;
        }
      | {
          mode: "pk";
          chainId: number;
          calls: Array<{ chainId: number; to: string; data: string; value: string }>;
        },
  ): Promise<string[]> {
    const calls = plan.calls;
    let txHashes: string[] = [];
    if (plan.mode === "wc") {
      txHashes = await sendWcTransactionBatchAndWait(calls);
      for (const txHash of txHashes) {
        void apiFetch("/tx/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ txHash, chainId: plan.chainId }),
        });
      }
      return txHashes;
    }
    const exec = await apiFetch("/positions/mint/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ calls }),
    });
    if (!exec.ok) {
      throw new Error(await readApiErrorBody(exec));
    }
    const out = (await exec.json()) as { txHashes: string[] };
    txHashes = out.txHashes;
    for (const txHash of txHashes) {
      void apiFetch("/tx/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ txHash, chainId: meChainId }),
      });
    }
    return txHashes;
  }

  async function fetchPairBalancesFromApi(): Promise<BalancesApi | null> {
    if (!tokenASymbol || !tokenBSymbol) return null;
    const qsBal = new URLSearchParams({
      chainId: String(meChainId),
      tokenA: tokenASymbol,
      tokenB: tokenBSymbol,
    });
    const resBal = await apiFetch(`/wallet/erc20-balances?${qsBal.toString()}`);
    if (!resBal.ok) return null;
    return (await resBal.json()) as BalancesApi;
  }

  async function refreshPairBalances(options?: {
    untilChangedFrom?: BalancesApi | null;
    maxAttempts?: number;
    intervalMs?: number;
  }): Promise<BalancesApi | null> {
    const waitForChange = options?.untilChangedFrom != null;
    const maxAttempts = options?.maxAttempts ?? (waitForChange ? 20 : 1);
    const intervalMs = options?.intervalMs ?? 1_500;
    let last: BalancesApi | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      last = await fetchPairBalancesFromApi();
      if (!last) return null;

      const unchanged =
        waitForChange &&
        options!.untilChangedFrom!.balance0 === last.balance0 &&
        options!.untilChangedFrom!.balance1 === last.balance1;

      if (!unchanged) {
        setBalancesApi(last);
        return last;
      }

      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
    }

    if (last) {
      setBalancesApi(last);
    }
    return last;
  }

  function applyMintWeiToForm(weiA: bigint, weiB: bigint) {
    if (!tokenAInfo || !tokenBInfo) return;
    amountSyncIgnoreRef.current = true;
    setAmountLead(null);
    setAmountADesired(formatWeiToDecimal(weiA, tokenAInfo.decimals));
    setAmountBDesired(formatWeiToDecimal(weiB, tokenBInfo.decimals));
  }

  function fullWalletPreviewFromApi(api: PreMintSwapPlanApiResponse): FullWalletPreview | null {
    if (!tokenAInfo || !tokenBInfo) return null;
    const [token0] = sortTokensLowercase(tokenAInfo.address, tokenBInfo.address);
    const aIsToken0 = token0.toLowerCase() === tokenAInfo.address.toLowerCase();
    const mintWeiA = BigInt(aIsToken0 ? api.mintPreview.amount0Desired : api.mintPreview.amount1Desired);
    const mintWeiB = BigInt(aIsToken0 ? api.mintPreview.amount1Desired : api.mintPreview.amount0Desired);

    let swapPlan: PreMintSwapPlan | null = null;
    if (api.swap !== null) {
      const tokenInAddr = api.swap.tokenIn as `0x${string}`;
      const tokenOutAddr = api.swap.tokenOut as `0x${string}`;
      const tokenInIsA = tokenInAddr.toLowerCase() === tokenAInfo.address.toLowerCase();
      swapPlan = {
        swapMode: "exact_in",
        tokenIn: tokenInAddr,
        tokenOut: tokenOutAddr,
        swapInWei: BigInt(api.swap.amountIn),
        plannedWeiA: mintWeiA,
        plannedWeiB: mintWeiB,
        tokenInSymbol: tokenInIsA ? tokenDisplayLabel(tokenAInfo) : tokenDisplayLabel(tokenBInfo),
        tokenOutSymbol: tokenInIsA ? tokenDisplayLabel(tokenBInfo) : tokenDisplayLabel(tokenAInfo),
        tokenInDecimals: tokenInIsA ? tokenAInfo.decimals : tokenBInfo.decimals,
      };
    }

    return { mintWeiA, mintWeiB, swapPlan, postSwapBalances: api.postSwapBalances };
  }

  /** After a full-wallet swap: refresh balances, re-plan if possible, always update mint form fields. */
  async function finalizeFullWalletAfterSwap(
    preview: FullWalletPreview,
    balanceBaseline: BalancesApi | null,
  ): Promise<{ mintWeiA: bigint; mintWeiB: bigint }> {
    let projectedBalances: BalancesApi | null = null;
    if (preview.postSwapBalances && balancesApi) {
      projectedBalances = postSwapBalancesToApi(preview.postSwapBalances, balancesApi);
      setBalancesApi(projectedBalances);
    }

    const freshBalances = await refreshPairBalances({
      untilChangedFrom: balanceBaseline,
      maxAttempts: 20,
      intervalMs: 1_500,
    });

    const balancesForPlan =
      freshBalances ??
      projectedBalances ??
      (preview.postSwapBalances && balancesApi
        ? postSwapBalancesToApi(preview.postSwapBalances, balancesApi)
        : balancesApi);

    const after = balancesForPlan ? await fetchFullWalletPlan(balancesForPlan) : null;
    const mintWeiA = after?.mintWeiA ?? preview.mintWeiA;
    const mintWeiB = after?.mintWeiB ?? preview.mintWeiB;

    setFullWalletPreview({
      mintWeiA,
      mintWeiB,
      swapPlan: null,
      postSwapBalances: after?.postSwapBalances ?? preview.postSwapBalances,
    });
    applyMintWeiToForm(mintWeiA, mintWeiB);
    return { mintWeiA, mintWeiB };
  }

  async function fetchFullWalletPlan(balancesOverride?: BalancesApi): Promise<FullWalletPreview | null> {
    const balancesForPlan = balancesOverride ?? balancesApi;
    if (!tokenAInfo || !tokenBInfo || fee === null || !derivedTicks || !poolState || !balancesForPlan) {
      setActionMsg(t("positions.new.fullWalletUnavailable"));
      return null;
    }
    const [token0, token1] = sortTokensLowercase(tokenAInfo.address, tokenBInfo.address);
    const balance0 = BigInt(balancesForPlan.balance0);
    const balance1 = BigInt(balancesForPlan.balance1);
    if (balance0 <= 0n && balance1 <= 0n) {
      setActionMsg(t("positions.new.fullWalletZeroBalances"));
      return null;
    }

    const res = await apiFetch("/positions/pre-mint-swap/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chainId: meChainId,
        token0,
        token1,
        fee,
        tickLower: derivedTicks.tickLower,
        tickUpper: derivedTicks.tickUpper,
        sqrtPriceX96: poolState.sqrtPriceX96,
        balance0: balancesForPlan.balance0,
        balance1: balancesForPlan.balance1,
        mode: "exact",
        ticksBelow: Math.max(0, Math.floor(offsetDown)),
        ticksAbove: Math.max(0, Math.floor(offsetUp)),
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      try {
        const j = JSON.parse(errText) as { error?: string; detail?: string };
        if (j.error && j.detail) {
          setActionMsg(`${j.error}: ${j.detail}`);
          return null;
        }
        if (j.error) {
          setActionMsg(j.error);
          return null;
        }
      } catch {
        /* not JSON */
      }
      setActionMsg(errText || res.statusText);
      return null;
    }

    const api = (await res.json()) as PreMintSwapPlanApiResponse;
    return fullWalletPreviewFromApi(api);
  }

  async function runFullWalletUseAll() {
    setBusy(true);
    setFullWalletLoading(true);
    setActionMsg(null);
    try {
      const preview = await fetchFullWalletPlan();
      if (preview === null) return;
      setFullWalletPreview(preview);

      if (preview.swapPlan !== null) {
        const swapBaseline = balancesApi;
        const swapped = await submitSwap(preview.swapPlan, { manageBusy: false, skipApplyMint: true });
        if (!swapped) return;
        await finalizeFullWalletAfterSwap(preview, swapBaseline);
        return;
      }

      applyMintWeiToForm(preview.mintWeiA, preview.mintWeiB);
      setActionMsg(t("positions.new.fullWalletNoSwapNeeded"));
    } finally {
      setBusy(false);
      setFullWalletLoading(false);
    }
  }

  async function submitSwap(
    preMintPlan: PreMintSwapPlan,
    options?: { manageBusy?: boolean; skipApplyMint?: boolean },
  ): Promise<boolean> {
    const manageBusy = options?.manageBusy !== false;
    const skipApplyMint = options?.skipApplyMint === true;
    if (manageBusy) setBusy(true);
    setActionMsg(null);
    try {
      if (!tokenAInfo || !tokenBInfo || fee === null || !derivedTicks) {
        setActionMsg(t("positions.new.swapUnavailable"));
        return false;
      }
      const [token0, token1] = sortTokensLowercase(tokenAInfo.address, tokenBInfo.address);
      const aIsToken0 = token0.toLowerCase() === tokenAInfo.address.toLowerCase();
      const planned0 = aIsToken0 ? preMintPlan.plannedWeiA : preMintPlan.plannedWeiB;
      const planned1 = aIsToken0 ? preMintPlan.plannedWeiB : preMintPlan.plannedWeiA;
      const amount0Desired = planned0.toString();
      const amount1Desired = planned1.toString();
      // #region agent log
      {
        const tokenInIsToken0 =
          preMintPlan.tokenIn.toLowerCase() === token0.toLowerCase();
        const clientMintLeg = tokenInIsToken0 ? planned0 : planned1;
        const clientBalanceIn = tokenInIsToken0
          ? BigInt(balancesApi?.balance0 ?? "0")
          : BigInt(balancesApi?.balance1 ?? "0");
        const clientSpendable =
          clientBalanceIn > clientMintLeg ? clientBalanceIn - clientMintLeg : 0n;
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "3abc5a" },
          body: JSON.stringify({
            sessionId: "3abc5a",
            runId: "pre-fix",
            hypothesisId: "H1,H2,H5",
            location: "PositionNewPage.tsx:submitSwap",
            message: "client swap prepare request",
            data: {
              tokenIn: preMintPlan.tokenIn,
              tokenOut: preMintPlan.tokenOut,
              swapInWei: preMintPlan.swapInWei.toString(),
              plannedWeiA: preMintPlan.plannedWeiA.toString(),
              plannedWeiB: preMintPlan.plannedWeiB.toString(),
              amount0Desired,
              amount1Desired,
              clientBalanceIn: clientBalanceIn.toString(),
              clientMintLeg: clientMintLeg.toString(),
              clientSpendable: clientSpendable.toString(),
              clientWouldFail: preMintPlan.swapInWei > clientSpendable,
              balancesApi0: balancesApi?.balance0 ?? null,
              balancesApi1: balancesApi?.balance1 ?? null,
            },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
      }
      // #endregion
      const prep = await apiFetch("/positions/mint/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chainId: meChainId,
          token0,
          token1,
          fee,
          tickLower: derivedTicks.tickLower,
          tickUpper: derivedTicks.tickUpper,
          amount0Desired,
          amount1Desired,
          amount0Min: "0",
          amount1Min: "0",
          mint: false,
          swap: {
            swapMode: preMintPlan.swapMode,
            tokenIn: preMintPlan.tokenIn,
            tokenOut: preMintPlan.tokenOut,
            amountIn: preMintPlan.swapInWei.toString(),
            slippageBps: SWAP_SLIPPAGE_BPS,
          },
        }),
      });
      if (!prep.ok) {
        const errText = await prep.text();
        try {
          const j = JSON.parse(errText) as { error?: string; detail?: string };
          if (j.error === "swap_insufficient_spendable") {
            setActionMsg(t("positions.new.swapInsufficientSpendable"));
            return false;
          }
          if (j.error && j.detail) {
            setActionMsg(`${j.error}: ${j.detail}`);
            return false;
          }
          if (j.error) {
            setActionMsg(j.error);
            return false;
          }
        } catch {
          /* not JSON */
        }
        setActionMsg(errText || prep.statusText);
        return false;
      }
      const signedPlan = (await prep.json()) as
        | {
            mode: "wc";
            chainId: number;
            calls: Array<{ chainId: number; to: string; data: string; value: string }>;
          }
        | {
            mode: "pk";
            chainId: number;
            calls: Array<{ chainId: number; to: string; data: string; value: string }>;
          };
      const txHashes = await runPlanCalls(signedPlan);
      await refreshPairBalances({ untilChangedFrom: balancesApi, maxAttempts: 20, intervalMs: 1_500 });
      if (!skipApplyMint) {
        applyMintWeiToForm(preMintPlan.plannedWeiA, preMintPlan.plannedWeiB);
      }
      setActionMsg(`${t("positions.detail.txSent")}: ${txHashes[txHashes.length - 1] ?? "unknown"}`);
      return true;
    } catch (e) {
      setActionMsg(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      if (manageBusy) setBusy(false);
    }
  }

  const parsedAutomationSettings = useMemo(
    () => parseAutomationSettingsDraft(bufferTicks, reinvestThresholdPct),
    [bufferTicks, reinvestThresholdPct],
  );

  const mintButtonLabel = useMemo(() => {
    if (!busy) return "Mint";
    if (submitPhase === "confirming") return t("positions.new.submitConfirming");
    if (submitPhase === "importing") return t("positions.new.submitImporting");
    if (submitPhase === "saving") return t("positions.new.submitSaving");
    return t("positions.new.submitWorking");
  }, [busy, submitPhase, t]);

  async function submit() {
    setBusy(true);
    setSubmitPhase(null);
    setActionMsg(null);
    try {
      if (!executorAddress) {
        setActionMsg(t("positions.new.noWallet"));
        return;
      }
      if (!tokenASymbol || !tokenBSymbol || fee === null) {
        setActionMsg(t("positions.new.incompleteSelection"));
        return;
      }
      if (!tokenAInfo || !tokenBInfo) {
        setActionMsg(t("positions.new.unknownToken"));
        return;
      }
      if (!derivedTicks) {
        setActionMsg(poolStateError ?? t("positions.new.poolStateError"));
        return;
      }
      if (!parsedAutomationSettings.ok) {
        setActionMsg(t("positions.list.autoSettingsInvalid"));
        return;
      }

      const nftTokenIdsBefore = await fetchPositionNftTokenIds(meChainId);

      let weiA: bigint;
      let weiB: bigint;

      if (fullWalletPreview?.swapPlan) {
        const swapBaseline = balancesApi;
        const swapped = await submitSwap(fullWalletPreview.swapPlan, { manageBusy: false, skipApplyMint: true });
        if (!swapped) return;
        const finalized = await finalizeFullWalletAfterSwap(fullWalletPreview, swapBaseline);
        weiA = finalized.mintWeiA;
        weiB = finalized.mintWeiB;
      } else if (autoSwap) {
        const swapped = await submitSwap(autoSwap, { manageBusy: false });
        if (!swapped) return;
        weiA = autoSwap.plannedWeiA;
        weiB = autoSwap.plannedWeiB;
      } else {
        await refreshPairBalances({ maxAttempts: 2, intervalMs: 300 });
        const parsedA = parseDecimalToWei(amountADesired, tokenAInfo.decimals);
        const parsedB = parseDecimalToWei(amountBDesired, tokenBInfo.decimals);
        if (parsedA === null || parsedB === null) {
          setActionMsg(t("positions.new.amountInvalid"));
          return;
        }
        weiA = parsedA;
        weiB = parsedB;
      }

      const [token0, token1] = sortTokensLowercase(tokenAInfo.address, tokenBInfo.address);
      const aIsToken0 = token0.toLowerCase() === tokenAInfo.address.toLowerCase();
      const amount0Desired = (aIsToken0 ? weiA : weiB).toString();
      const amount1Desired = (aIsToken0 ? weiB : weiA).toString();
      const amount0Min = aIsToken0 ? amountAMin : amountBMin;
      const amount1Min = aIsToken0 ? amountBMin : amountAMin;

      const prep = await apiFetch("/positions/mint/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chainId: meChainId,
          token0,
          token1,
          fee,
          tickLower: derivedTicks.tickLower,
          tickUpper: derivedTicks.tickUpper,
          amount0Desired,
          amount1Desired,
          amount0Min,
          amount1Min,
        }),
      });
      if (!prep.ok) {
        const prepErr = await readApiErrorBody(prep);
        setActionMsg(prepErr);
        return;
      }
      const plan = (await prep.json()) as
        | {
            mode: "wc";
            chainId: number;
            calls: Array<{ chainId: number; to: string; data: string; value: string }>;
          }
        | {
            mode: "pk";
            chainId: number;
            calls: Array<{ chainId: number; to: string; data: string; value: string }>;
          };

      setSubmitPhase("confirming");
      setActionMsg(t("positions.new.submitConfirming"));
      const txHashes = await runPlanCalls(plan);

      const lastMintTxHash = txHashes.length > 0 ? txHashes[txHashes.length - 1] : undefined;
      if (!lastMintTxHash) {
        setActionMsg(t("positions.new.importPositionFailed"));
        navigate("/positions");
        return;
      }

      setSubmitPhase("importing");
      setActionMsg(t("positions.new.submitImporting"));
      const newPosition = await importMintedPositionWithRetry({
        chainId: meChainId,
        address: executorAddress,
        lastMintTxHash,
        nftTokenIdsBefore,
        bufferTicks: parsedAutomationSettings.bufferTicks,
      });
      if (!newPosition) {
        setActionMsg(
          `${t("positions.detail.txSent")}: ${lastMintTxHash} — ${t("positions.new.importPositionFailed")}`,
        );
        navigate("/positions");
        return;
      }

      setSubmitPhase("saving");
      setActionMsg(t("positions.new.submitSaving"));
      const suggested = resolveSuggestedAutoRebalanceTicks(newPosition.automation);
      try {
        const persistResult = await persistMintAutomationSettings(newPosition, {
          bufferTicks: parsedAutomationSettings.bufferTicks,
          bufferInsideEnabled,
          reinvestEnabled,
          reinvestThresholdPct: parsedAutomationSettings.reinvestThresholdPct,
          ticksBelowPrice: suggested.ticksBelowPrice,
          ticksAbovePrice: suggested.ticksAbovePrice,
        });
        if (persistResult.reinvestError) {
          setActionMsg(
            `${t("positions.detail.txSent")}: ${lastMintTxHash} — ${persistResult.reinvestError}`,
          );
        } else {
          setActionMsg(`${t("positions.detail.txSent")}: ${lastMintTxHash}`);
        }
      } catch (e) {
        setActionMsg(
          `${t("positions.detail.txSent")}: ${txHashes[txHashes.length - 1] ?? "unknown"} — ${e instanceof Error ? e.message : String(e)}`,
        );
        navigate("/positions");
        return;
      }

      navigate("/positions");
    } finally {
      setSubmitPhase(null);
      setBusy(false);
    }
  }

  const canSubmit =
    !busy &&
    !fullWalletLoading &&
    Boolean(tokenASymbol) &&
    Boolean(tokenBSymbol) &&
    fee !== null &&
    !pairUnsupported &&
    !feesLoading &&
    !feesError &&
    Boolean(derivedTicks) &&
    !poolStateLoading &&
    !poolStateError &&
    parsedAutomationSettings.ok;

  const canFullWallet = useMemo(() => {
    if (!canSubmit || !tokenAInfo || !tokenBInfo || !balancesApi) return false;
    const { balanceAWei, balanceBWei } = mapSortedBalancesToAB(tokenAInfo, tokenBInfo, balancesApi);
    return balanceAWei > 0n && balanceBWei > 0n;
  }, [canSubmit, tokenAInfo, tokenBInfo, balancesApi]);

  const labelA = tokenAInfo ? tokenDisplayLabel(tokenAInfo) : "A";
  const labelB = tokenBInfo ? tokenDisplayLabel(tokenBInfo) : "B";

  const spotPriceLine = useMemo(() => {
    if (!poolState || !tokenAInfo || !tokenBInfo) return null;
    let sqrt: bigint;
    try {
      sqrt = BigInt(poolState.sqrtPriceX96);
    } catch {
      return null;
    }
    const tokenAIsToken0 = tokenAInfo.address.toLowerCase() < tokenBInfo.address.toLowerCase();
    const dec0 = tokenAIsToken0 ? tokenAInfo.decimals : tokenBInfo.decimals;
    const dec1 = tokenAIsToken0 ? tokenBInfo.decimals : tokenAInfo.decimals;
    const bPerA = spotBPerAFromSqrtX96(sqrt, dec0, dec1, tokenAIsToken0);
    if (!bPerA) return null;
    const { num, den } = priceQuoteInverted ? { num: bPerA.den, den: bPerA.num } : bPerA;
    const priceStr = rationalToTrimmedDecimalString(num, den, 10);
    if (!priceStr) return null;
    if (priceQuoteInverted) {
      return t("positions.new.spotPrice", { price: priceStr, quote: labelA, base: labelB });
    }
    return t("positions.new.spotPrice", { price: priceStr, quote: labelB, base: labelA });
  }, [poolState, tokenAInfo, tokenBInfo, priceQuoteInverted, labelA, labelB, t]);

  return (
    <div>
      <div className="row">
        <h2 style={{ margin: 0 }}>{t("positions.new.title")}</h2>
        <button type="button" onClick={goBack}>
          Back
        </button>
      </div>
      <p className="muted">{t("positions.new.placeholder")}</p>

      <div className="card stack" style={{ marginTop: "0.75rem" }}>
        <label className="stack">
          <span className="muted">{t("positions.new.tokenA")}</span>
          <select
            value={tokenASymbol}
            onChange={(e) => setTokenASymbol(e.target.value as TokenSymbol | "")}
          >
            <option value="">{t("positions.new.selectToken")}</option>
            {chainTokens.map((token) => (
              <option key={token.symbol} value={token.symbol}>
                {tokenDisplayLabel(token)}
              </option>
            ))}
          </select>
        </label>

        <label className="stack">
          <span className="muted">{t("positions.new.tokenB")}</span>
          <select
            value={tokenBSymbol}
            onChange={(e) => setTokenBSymbol(e.target.value as TokenSymbol | "")}
            disabled={!tokenASymbol}
          >
            <option value="">{t("positions.new.selectToken")}</option>
            {tokenBOptions.map((token) => (
              <option key={token.symbol} value={token.symbol}>
                {tokenDisplayLabel(token)}
              </option>
            ))}
          </select>
        </label>

        <label className="stack">
          <span className="muted">{t("positions.new.fee")}</span>
          <select
            value={fee !== null ? String(fee) : ""}
            onChange={(e) => {
              const v = e.target.value;
              setFee(v === "" ? null : (Number(v) as FeeTier));
            }}
            disabled={feesLoading || availableFees.length === 0}
          >
            <option value="">{t("positions.new.selectFee")}</option>
            {availableFees.map((tier) => (
              <option key={tier} value={String(tier)}>
                {(tier / 10_000).toFixed(4).replace(/\.?0+$/, "")}% ({tier})
              </option>
            ))}
          </select>
        </label>
        {feesLoading ? <p className="muted">{t("positions.new.feesLoading")}</p> : null}
        {feesError ? (
          <p className="arus-deficit">
            {t("positions.new.feesError")}: {feesError}
          </p>
        ) : null}
        {pairUnsupported ? (
          <p className="muted">{t("positions.new.pairUnsupported")}</p>
        ) : null}

        {poolStateLoading ? <p className="muted">{t("positions.new.poolStateLoading")}</p> : null}
        {poolStateError ? <p className="arus-deficit">{t("positions.new.poolStateError")}: {poolStateError}</p> : null}

        {!pairUnsupported && tokenASymbol && tokenBSymbol && fee !== null ? (
          <>
            <label className="stack">
              <span className="muted">{t("positions.new.tickOffsetDown")}</span>
              <input
                type="number"
                min={0}
                step={1}
                value={offsetDown}
                onChange={(e) => {
                  const n = Math.floor(Number(e.target.value));
                  setOffsetDown(Number.isFinite(n) && n >= 0 ? n : 0);
                }}
              />
            </label>
            <label className="stack">
              <span className="muted">{t("positions.new.tickOffsetUp")}</span>
              <input
                type="number"
                min={0}
                step={1}
                value={offsetUp}
                onChange={(e) => {
                  const n = Math.floor(Number(e.target.value));
                  setOffsetUp(Number.isFinite(n) && n >= 0 ? n : 0);
                }}
              />
            </label>
            {poolState && tokenAInfo && tokenBInfo && spotPriceLine ? (
              <div className="position-new-spot-row muted" style={{ fontSize: "0.875rem" }}>
                <span className="position-new-spot-text">{spotPriceLine}</span>
                <button type="button" onClick={() => setPriceQuoteInverted((v) => !v)}>
                  {t("positions.new.flipPriceQuote")}
                </button>
              </div>
            ) : null}
            {derivedTicks && poolState ? (
              <p className="muted position-new-tick-line" style={{ fontSize: "0.875rem" }}>
                {t("positions.new.tickResolved")}: {derivedTicks.tickLower} / {derivedTicks.tickUpper}
                {" · "}
                {t("positions.new.poolMeta", {
                  tick: poolState.currentTick,
                  spacing: poolState.tickSpacing,
                })}
              </p>
            ) : null}

            <div className="position-settings-reinvest" style={{ marginTop: "0.5rem" }}>
              <p className="muted" style={{ margin: "0 0 0.35rem" }}>
                {t("positions.new.automationSettings")}
              </p>
              <label className="position-settings-reinvest-row">
                <span className="muted">{t("positions.new.bufferTicks")}</span>
                <input
                  className="position-settings-reinvest-threshold"
                  type="number"
                  min={0}
                  step={1}
                  value={bufferTicks}
                  onChange={(e) => setBufferTicks(e.target.value)}
                />
              </label>
              <label className="position-settings-reinvest-row">
                <span className="muted">{t("positions.new.bufferInsideEnabled")}</span>
                <input
                  type="checkbox"
                  className="position-settings-reinvest-checkbox"
                  checked={bufferInsideEnabled}
                  onChange={(e) => setBufferInsideEnabled(e.target.checked)}
                />
              </label>
              <label className="position-settings-reinvest-row">
                <span className="muted">{t("positions.new.reinvestEnabled")}</span>
                <input
                  type="checkbox"
                  className="position-settings-reinvest-checkbox"
                  checked={reinvestEnabled}
                  onChange={(e) => setReinvestEnabled(e.target.checked)}
                />
              </label>
              <label className="position-settings-reinvest-row">
                <span className="muted">{t("positions.new.reinvestThresholdPct")}</span>
                <input
                  className="position-settings-reinvest-threshold"
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  value={reinvestThresholdPct}
                  onChange={(e) => setReinvestThresholdPct(e.target.value)}
                  disabled={!reinvestEnabled}
                />
              </label>
            </div>
          </>
        ) : null}

        <div className="position-new-amounts-row">
          <div className="position-new-amount-col">
            <span className="muted">
              {t("positions.new.amountA")} ({labelA})
            </span>
            <div className="position-new-amount-input-row">
              <input
                type="text"
                value={amountADesired}
                onChange={(e) => {
                  setAmountADesired(e.target.value);
                  setAmountLead("A");
                }}
                placeholder={labelA}
                inputMode="decimal"
              />
              <button
                type="button"
                disabled={!derivedTicks || !poolState || !balancesApi}
                onClick={() => void applyMax("A")}
              >
                {t("positions.new.max")}
              </button>
            </div>
            {tokenAInfo && balancesApi && deficitLines.parseOk && deficitLines.shortA !== null ? (
              <span className="arus-deficit" style={{ fontSize: "0.8125rem" }}>
                {t("positions.new.shortBy", {
                  amount: formatShortfallWei(deficitLines.shortA, tokenAInfo.decimals),
                  symbol: labelA,
                })}
              </span>
            ) : null}
          </div>
          <div className="position-new-amount-col">
            <span className="muted">
              {t("positions.new.amountB")} ({labelB})
            </span>
            <div className="position-new-amount-input-row">
              <input
                type="text"
                value={amountBDesired}
                onChange={(e) => {
                  setAmountBDesired(e.target.value);
                  setAmountLead("B");
                }}
                placeholder={labelB}
                inputMode="decimal"
              />
              <button
                type="button"
                disabled={!derivedTicks || !poolState || !balancesApi}
                onClick={() => void applyMax("B")}
              >
                {t("positions.new.max")}
              </button>
            </div>
            {tokenBInfo && balancesApi && deficitLines.parseOk && deficitLines.shortB !== null ? (
              <span className="arus-deficit" style={{ fontSize: "0.8125rem" }}>
                {t("positions.new.shortBy", {
                  amount: formatShortfallWei(deficitLines.shortB, tokenBInfo.decimals),
                  symbol: labelB,
                })}
              </span>
            ) : null}
          </div>
        </div>

        {tokenAInfo && tokenBInfo && balancesApi && deficitLines.parseOk ? (
          deficitLines.shortA === null && deficitLines.shortB === null ? (
            <p className="muted" style={{ fontSize: "0.875rem", marginTop: "0.35rem" }}>
              {t("positions.new.sufficientBalance")}
            </p>
          ) : null
        ) : null}

        {canFullWallet && tokenAInfo && tokenBInfo ? (
          <div className="card stack" style={{ marginTop: "0.5rem" }}>
            <p className="muted" style={{ margin: 0 }}>
              {t("positions.new.fullWalletHint")}
            </p>
            {fullWalletPreview ? (
              <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                {fullWalletPreview.swapPlan
                  ? t("positions.new.fullWalletPreviewSwap", {
                      swapIn: formatWeiToDecimal(
                        fullWalletPreview.swapPlan.swapInWei,
                        fullWalletPreview.swapPlan.tokenInDecimals,
                      ),
                      tokenIn: fullWalletPreview.swapPlan.tokenInSymbol,
                      tokenOut: fullWalletPreview.swapPlan.tokenOutSymbol,
                      mintA: formatWeiToDecimal(fullWalletPreview.mintWeiA, tokenAInfo.decimals),
                      mintB: formatWeiToDecimal(fullWalletPreview.mintWeiB, tokenBInfo.decimals),
                      labelA,
                      labelB,
                    })
                  : t("positions.new.fullWalletPreviewMintOnly", {
                      mintA: formatWeiToDecimal(fullWalletPreview.mintWeiA, tokenAInfo.decimals),
                      mintB: formatWeiToDecimal(fullWalletPreview.mintWeiB, tokenBInfo.decimals),
                      labelA,
                      labelB,
                    })}
              </p>
            ) : null}
            <button
              type="button"
              disabled={busy || fullWalletLoading || !canSubmit}
              onClick={() => void runFullWalletUseAll()}
            >
              {fullWalletLoading
                ? t("positions.new.fullWalletBusy")
                : t("positions.new.fullWalletUseAll")}
            </button>
          </div>
        ) : null}

        {autoSwap && tokenAInfo && tokenBInfo ? (
          <div className="card stack" style={{ marginTop: "0.5rem" }}>
            <p className="muted" style={{ margin: 0 }}>
              {t("positions.new.swapHintProportional", {
                ...swapHintTickOffsets,
                sellPercent: autoSwap.sellPercentOfWalletIn,
                swapFractionLine: autoSwap.swapFractionLine,
                swapIn: formatWeiToDecimal(autoSwap.swapInWei, autoSwap.tokenInDecimals),
                tokenIn: autoSwap.tokenInSymbol,
                tokenOut: autoSwap.tokenOutSymbol,
                mintA: formatWeiToDecimal(autoSwap.plannedWeiA, tokenAInfo.decimals),
                mintB: formatWeiToDecimal(autoSwap.plannedWeiB, tokenBInfo.decimals),
                labelA,
                labelB,
              })}
            </p>
            <button type="button" disabled={busy || !canSubmit} onClick={() => void submitSwap(autoSwap)}>
              {busy ? t("positions.new.swapBusy") : t("positions.new.swap")}
            </button>
          </div>
        ) : null}

        <button
          type="button"
          className="primary"
          disabled={!canSubmit}
          onClick={() => void submit()}
        >
          {mintButtonLabel}
        </button>
        {actionMsg ? <p className="muted">{actionMsg}</p> : null}
      </div>
    </div>
  );
}
