import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import type { FeeTier, TokenSymbol } from "@arus/contracts";
import { MAX_TICK, MIN_TICK } from "@arus/domain";
import {
  getTokenBySymbolFromList,
  useRegistryTokens,
  type RegistryToken,
} from "../hooks/useRegistry";
import { parseAutomationSettingsDraft } from "../lib/positionAutomation";
import { apiFetch, ME_SYNCED_EVENT, readApiErrorBody, SESSION_READY_EVENT } from "../lib/api";
import { useActivity } from "../lib/activity/ActivityProvider";
import type { MintCreateParams } from "../lib/activity/activityTypes";
import {
  fetchPreMintSwapPlan,
  mapApiPlanToPreview,
  sortTokensLowercase,
  type MintPlanPreview,
} from "../lib/mintPlan";
import {
  computeWalletUsdBreakdown,
  formatUsdNumber,
  scaleBalancesToDepositPercent,
  scaleBalancesToDepositUsd,
} from "../lib/positionUsd";
import { formatWeiToDecimal, parseDecimalToUsd } from "../lib/tokenFormat";

const Q192_SPOT = 1n << 192n;

function tokenDisplayLabel(info: RegistryToken): string {
  return info.uiLabel ?? info.symbol;
}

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

function mapSortedBalancesToAB(
  tokenA: RegistryToken,
  api: BalancesApi,
): { balanceAWei: bigint; balanceBWei: bigint } {
  const aIsToken0 = tokenA.address.toLowerCase() === api.token0.toLowerCase();
  return {
    balanceAWei: BigInt(aIsToken0 ? api.balance0 : api.balance1),
    balanceBWei: BigInt(aIsToken0 ? api.balance1 : api.balance0),
  };
}

export function PositionNewPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { startMintCreate, isMintInFlight, activeMint } = useActivity();

  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [createStarted, setCreateStarted] = useState(false);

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

  const [depositUsdInput, setDepositUsdInput] = useState("");
  const [depositPercent, setDepositPercent] = useState(100);

  const [planPreview, setPlanPreview] = useState<MintPlanPreview | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  const [priceQuoteInverted, setPriceQuoteInverted] = useState(false);

  const tokenBOptions = useMemo<RegistryToken[]>(
    () => chainTokens.filter((token) => token.symbol !== tokenASymbol),
    [chainTokens, tokenASymbol],
  );

  const tokenAInfo = tokenASymbol ? getTokenBySymbolFromList(registryTokens, tokenASymbol) : null;
  const tokenBInfo = tokenBSymbol ? getTokenBySymbolFromList(registryTokens, tokenBSymbol) : null;

  const mintBusy = isMintInFlight(meChainId);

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
    setDepositUsdInput("");
    setDepositPercent(100);
    setPlanPreview(null);
    setPlanError(null);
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
          setBalancesApi((await resBal.json()) as BalancesApi);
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

  const parsedAutomationSettings = useMemo(
    () => parseAutomationSettingsDraft(bufferTicks, reinvestThresholdPct),
    [bufferTicks, reinvestThresholdPct],
  );

  const walletBreakdown = useMemo(() => {
    if (!tokenAInfo || !tokenBInfo || !balancesApi || !poolState) return null;
    const { balanceAWei, balanceBWei } = mapSortedBalancesToAB(tokenAInfo, balancesApi);
    const sqrtP = BigInt(poolState.sqrtPriceX96);
    const aIsToken0 = tokenAInfo.address.toLowerCase() < tokenBInfo.address.toLowerCase();
    return {
      balanceAWei,
      balanceBWei,
      aIsToken0,
      usd: computeWalletUsdBreakdown(
        balanceAWei,
        balanceBWei,
        tokenAInfo.decimals,
        tokenBInfo.decimals,
        sqrtP,
        tokenAInfo.symbol,
        tokenBInfo.symbol,
        aIsToken0,
      ),
    };
  }, [tokenAInfo, tokenBInfo, balancesApi, poolState]);

  useEffect(() => {
    if (walletBreakdown?.usd.hasUsd && depositUsdInput === "" && walletBreakdown.usd.totalUsd > 0) {
      setDepositUsdInput(walletBreakdown.usd.totalUsd.toFixed(2));
    }
  }, [walletBreakdown, depositUsdInput]);

  const scaledDepositBalances = useMemo(() => {
    if (!balancesApi || !walletBreakdown) return null;
    const balance0 = BigInt(balancesApi.balance0);
    const balance1 = BigInt(balancesApi.balance1);
    if (balance0 <= 0n && balance1 <= 0n) return null;

    if (walletBreakdown.usd.hasUsd) {
      const depositUsd = parseDecimalToUsd(depositUsdInput);
      if (depositUsd === null || depositUsd <= 0) return null;
      if (depositUsd > walletBreakdown.usd.totalUsd * 1.0001) return null;
      return scaleBalancesToDepositUsd(balance0, balance1, walletBreakdown.usd.totalUsd, depositUsd);
    }

    if (depositPercent <= 0) return null;
    return scaleBalancesToDepositPercent(balance0, balance1, depositPercent);
  }, [balancesApi, walletBreakdown, depositUsdInput, depositPercent]);

  useEffect(() => {
    if (
      !tokenAInfo ||
      !tokenBInfo ||
      fee === null ||
      !derivedTicks ||
      !poolState ||
      !scaledDepositBalances
    ) {
      setPlanPreview(null);
      setPlanError(null);
      setPlanLoading(false);
      return;
    }

    if (scaledDepositBalances.balance0 <= 0n && scaledDepositBalances.balance1 <= 0n) {
      setPlanPreview(null);
      setPlanError(t("positions.new.depositZero"));
      return;
    }

    const ac = new AbortController();
    setPlanLoading(true);
    setPlanError(null);

    const timer = window.setTimeout(() => {
      void (async () => {
        const [token0, token1] = sortTokensLowercase(tokenAInfo.address, tokenBInfo.address);
        const result = await fetchPreMintSwapPlan({
          chainId: meChainId,
          token0,
          token1,
          fee,
          tickLower: derivedTicks.tickLower,
          tickUpper: derivedTicks.tickUpper,
          sqrtPriceX96: poolState.sqrtPriceX96,
          balance0: scaledDepositBalances.balance0.toString(),
          balance1: scaledDepositBalances.balance1.toString(),
          ticksBelow: Math.max(0, Math.floor(offsetDown)),
          ticksAbove: Math.max(0, Math.floor(offsetUp)),
        });

        if (ac.signal.aborted) return;
        setPlanLoading(false);

        if (!result.ok) {
          setPlanPreview(null);
          setPlanError(result.error);
          return;
        }

        setPlanPreview(
          mapApiPlanToPreview(
            result.api,
            tokenAInfo.address,
            tokenBInfo.address,
            tokenDisplayLabel(tokenAInfo),
            tokenDisplayLabel(tokenBInfo),
            tokenAInfo.decimals,
            tokenBInfo.decimals,
          ),
        );
      })();
    }, 400);

    return () => {
      ac.abort();
      window.clearTimeout(timer);
    };
  }, [
    tokenAInfo,
    tokenBInfo,
    fee,
    derivedTicks,
    poolState,
    scaledDepositBalances,
    meChainId,
    offsetDown,
    offsetUp,
    t,
  ]);

  const canSubmit =
    !mintBusy &&
    Boolean(tokenASymbol) &&
    Boolean(tokenBSymbol) &&
    fee !== null &&
    !pairUnsupported &&
    !feesLoading &&
    !feesError &&
    Boolean(derivedTicks) &&
    !poolStateLoading &&
    !poolStateError &&
    parsedAutomationSettings.ok &&
    Boolean(planPreview) &&
    !planLoading &&
    !planError &&
    Boolean(scaledDepositBalances) &&
    (scaledDepositBalances?.balance0 ?? 0n) + (scaledDepositBalances?.balance1 ?? 0n) > 0n;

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

  async function handleCreate() {
    setActionMsg(null);
    if (mintBusy) {
      setActionMsg(t("positions.new.createInFlight"));
      return;
    }
    if (!executorAddress) {
      setActionMsg(t("positions.new.noWallet"));
      return;
    }
    if (!tokenAInfo || !tokenBInfo || fee === null || !derivedTicks || !planPreview || !parsedAutomationSettings.ok) {
      return;
    }

    const [token0, token1] = sortTokensLowercase(tokenAInfo.address, tokenBInfo.address);
    const aIsToken0 = token0.toLowerCase() === tokenAInfo.address.toLowerCase();

    let depositScaleBps = 10000;
    if (walletBreakdown?.usd.hasUsd && walletBreakdown.usd.totalUsd > 0) {
      const depositUsd = parseDecimalToUsd(depositUsdInput) ?? walletBreakdown.usd.totalUsd;
      depositScaleBps = Math.max(
        1,
        Math.min(10000, Math.round((depositUsd / walletBreakdown.usd.totalUsd) * 10000)),
      );
    } else if (depositPercent > 0) {
      depositScaleBps = Math.max(1, Math.min(10000, Math.round(depositPercent * 100)));
    }

    const params: MintCreateParams = {
      chainId: meChainId,
      executorAddress,
      token0,
      token1,
      tokenASymbol: tokenAInfo.symbol,
      tokenBSymbol: tokenBInfo.symbol,
      labelA,
      labelB,
      decimalsA: tokenAInfo.decimals,
      decimalsB: tokenBInfo.decimals,
      aIsToken0,
      fee,
      tickLower: derivedTicks.tickLower,
      tickUpper: derivedTicks.tickUpper,
      mintWeiA: planPreview.mintWeiA,
      mintWeiB: planPreview.mintWeiB,
      swapPlan: planPreview.swapPlan
        ? {
            swapMode: "exact_in",
            tokenIn: planPreview.swapPlan.tokenIn,
            tokenOut: planPreview.swapPlan.tokenOut,
            swapInWei: planPreview.swapPlan.swapInWei,
            plannedWeiA: planPreview.swapPlan.plannedWeiA,
            plannedWeiB: planPreview.swapPlan.plannedWeiB,
          }
        : null,
      automation: {
        bufferTicks: parsedAutomationSettings.bufferTicks,
        bufferInsideEnabled,
        reinvestEnabled,
        reinvestThresholdPct: parsedAutomationSettings.reinvestThresholdPct,
      },
      planRefresh: poolState
        ? {
            tokenASymbol: tokenAInfo.symbol,
            tokenBSymbol: tokenBInfo.symbol,
            sqrtPriceX96: poolState.sqrtPriceX96,
            ticksBelow: Math.max(0, Math.floor(offsetDown)),
            ticksAbove: Math.max(0, Math.floor(offsetUp)),
            depositScaleBps,
          }
        : undefined,
    };

    setCreateStarted(true);
    const ok = await startMintCreate(params);
    if (ok) {
      setActionMsg(t("positions.new.createStarted"));
    } else if (!mintBusy) {
      setActionMsg(t("positions.new.createInFlight"));
    }
  }

  const depositPercentFromUsd = useMemo(() => {
    if (!walletBreakdown?.usd.hasUsd) return depositPercent;
    const depositUsd = parseDecimalToUsd(depositUsdInput);
    if (depositUsd === null || walletBreakdown.usd.totalUsd <= 0) return 0;
    return Math.min(100, Math.max(0, (depositUsd / walletBreakdown.usd.totalUsd) * 100));
  }, [walletBreakdown, depositUsdInput, depositPercent]);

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

            {walletBreakdown && tokenAInfo && tokenBInfo ? (
              <div className="card stack position-new-deposit-card">
                <p className="muted" style={{ margin: 0 }}>
                  {t("positions.new.depositSection")}
                </p>
                <div className="position-new-wallet-row">
                  <span>
                    {walletBreakdown.usd.hasUsd
                      ? t("positions.new.walletBalanceLine", {
                          amount: formatWeiToDecimal(walletBreakdown.balanceAWei, tokenAInfo.decimals),
                          symbol: labelA,
                          usd: formatUsdNumber(walletBreakdown.usd.legAUsd, i18n.language),
                        })
                      : t("positions.new.walletBalanceTokenOnly", {
                          amount: formatWeiToDecimal(walletBreakdown.balanceAWei, tokenAInfo.decimals),
                          symbol: labelA,
                        })}
                  </span>
                </div>
                <div className="position-new-wallet-row">
                  <span>
                    {walletBreakdown.usd.hasUsd
                      ? t("positions.new.walletBalanceLine", {
                          amount: formatWeiToDecimal(walletBreakdown.balanceBWei, tokenBInfo.decimals),
                          symbol: labelB,
                          usd: formatUsdNumber(walletBreakdown.usd.legBUsd, i18n.language),
                        })
                      : t("positions.new.walletBalanceTokenOnly", {
                          amount: formatWeiToDecimal(walletBreakdown.balanceBWei, tokenBInfo.decimals),
                          symbol: labelB,
                        })}
                  </span>
                </div>
                {walletBreakdown.usd.hasUsd ? (
                  <>
                    <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                      {t("positions.new.depositAvailable", {
                        amount: formatUsdNumber(walletBreakdown.usd.totalUsd, i18n.language),
                      })}
                    </p>
                    <label className="stack">
                      <span className="muted">{t("positions.new.depositUsd")}</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={depositUsdInput}
                        onChange={(e) => setDepositUsdInput(e.target.value)}
                      />
                    </label>
                    <input
                      className="position-new-deposit-slider"
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={Math.round(depositPercentFromUsd)}
                      onChange={(e) => {
                        const pct = Number(e.target.value);
                        setDepositPercent(pct);
                        if (walletBreakdown.usd.hasUsd) {
                          const usd = (walletBreakdown.usd.totalUsd * pct) / 100;
                          setDepositUsdInput(usd.toFixed(2));
                        }
                      }}
                    />
                  </>
                ) : (
                  <>
                    <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                      {t("positions.new.depositUsdUnavailable")}
                    </p>
                    <label className="stack">
                      <span className="muted">
                        {t("positions.new.depositPercent")}: {depositPercent}%
                      </span>
                      <input
                        className="position-new-deposit-slider"
                        type="range"
                        min={1}
                        max={100}
                        step={1}
                        value={depositPercent}
                        onChange={(e) => setDepositPercent(Number(e.target.value))}
                      />
                    </label>
                  </>
                )}
              </div>
            ) : null}

            {planLoading ? (
              <p className="muted position-new-plan-card">{t("positions.new.planLoading")}</p>
            ) : planError ? (
              <p className="arus-deficit position-new-plan-card">{t("positions.new.planError")}: {planError}</p>
            ) : planPreview && tokenAInfo && tokenBInfo ? (
              <div className="card stack position-new-plan-card">
                <p className="muted" style={{ margin: 0 }}>
                  {t("positions.new.planSection")}
                </p>
                {planPreview.swapPlan ? (
                  <p className="muted" style={{ margin: 0 }}>
                    {t("positions.new.planSwap", {
                      swapIn: formatWeiToDecimal(
                        planPreview.swapPlan.swapInWei,
                        planPreview.swapPlan.tokenInDecimals,
                      ),
                      tokenIn: planPreview.swapPlan.tokenInSymbol,
                      tokenOut: planPreview.swapPlan.tokenOutSymbol,
                    })}
                  </p>
                ) : (
                  <p className="muted" style={{ margin: 0 }}>
                    {t("positions.new.planMintOnly")}
                  </p>
                )}
                <p className="muted" style={{ margin: 0 }}>
                  {t("positions.new.planMint", {
                    mintA: formatWeiToDecimal(planPreview.mintWeiA, tokenAInfo.decimals),
                    mintB: formatWeiToDecimal(planPreview.mintWeiB, tokenBInfo.decimals),
                    labelA,
                    labelB,
                  })}
                </p>
                {walletBreakdown?.usd.hasUsd ? (
                  <p className="muted" style={{ margin: 0 }}>
                    {t("positions.new.planTotalUsd", {
                      amount: formatUsdNumber(
                        parseDecimalToUsd(depositUsdInput) ?? walletBreakdown.usd.totalUsd,
                        i18n.language,
                      ),
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}

        {(createStarted || activeMint) && mintBusy ? (
          <p className="position-new-creating-banner muted">{t("positions.new.createStarted")}</p>
        ) : null}

        <button
          type="button"
          className="primary"
          disabled={!canSubmit}
          onClick={() => void handleCreate()}
        >
          {mintBusy ? t("positions.new.submitWorking") : t("positions.new.createPosition")}
        </button>
        {actionMsg ? <p className="muted">{actionMsg}</p> : null}
      </div>
    </div>
  );
}
