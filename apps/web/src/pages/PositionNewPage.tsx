import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  getFeeTiers,
  getTokenBySymbol,
  getTokens,
  type FeeTier,
  type TokenInfo,
  type TokenSymbol,
} from "@arus/contracts";
import { apiFetch, readApiErrorBody } from "../lib/api";
import { sendWcTransaction } from "../lib/walletconnect";

/** Uniswap v3 requires token0 < token1 (lowercase hex). */
function sortTokensLowercase(a: `0x${string}`, b: `0x${string}`): [`0x${string}`, `0x${string}`] {
  return a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
}

export function PositionNewPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const [busy, setBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const [meChainId, setMeChainId] = useState<number>(8453);
  const [executorAddress, setExecutorAddress] = useState<string | null>(null);

  const chainTokens = useMemo<TokenInfo[]>(() => getTokens(meChainId), [meChainId]);

  const [tokenASymbol, setTokenASymbol] = useState<TokenSymbol | "">("");
  const [tokenBSymbol, setTokenBSymbol] = useState<TokenSymbol | "">("");
  const [fee, setFee] = useState<FeeTier | null>(null);
  const [tickLower, setTickLower] = useState<number>(-60000);
  const [tickUpper, setTickUpper] = useState<number>(60000);
  const [amountADesired, setAmountADesired] = useState<string>("0");
  const [amountBDesired, setAmountBDesired] = useState<string>("0");
  // For MVP: keep mins at 0; UI can be extended later.
  const amountAMin = "0";
  const amountBMin = "0";

  const [swapTokenIn, setSwapTokenIn] = useState("");
  const [swapTokenOut, setSwapTokenOut] = useState("");
  const [swapRouter, setSwapRouter] = useState("");
  const [swapFee, setSwapFee] = useState<number>(500);
  const [swapAmountIn, setSwapAmountIn] = useState<string>("0");
  const [swapAmountOutMin, setSwapAmountOutMin] = useState<string>("0");

  const hasSwap = useMemo(
    () => Boolean(swapTokenIn && swapTokenOut && swapRouter),
    [swapTokenIn, swapTokenOut, swapRouter],
  );

  const tokenBOptions = useMemo<TokenInfo[]>(
    () => chainTokens.filter((token) => token.symbol !== tokenASymbol),
    [chainTokens, tokenASymbol],
  );

  const availableFees = useMemo<FeeTier[]>(() => {
    if (!tokenASymbol || !tokenBSymbol) return [];
    return getFeeTiers(meChainId, tokenASymbol, tokenBSymbol);
  }, [meChainId, tokenASymbol, tokenBSymbol]);

  // Reset tokenB/fee when the chain (and therefore its tokens) changes.
  useEffect(() => {
    if (tokenASymbol && !chainTokens.some((token) => token.symbol === tokenASymbol)) {
      setTokenASymbol("");
    }
    if (tokenBSymbol && !chainTokens.some((token) => token.symbol === tokenBSymbol)) {
      setTokenBSymbol("");
    }
  }, [chainTokens, tokenASymbol, tokenBSymbol]);

  // Keep tokenB distinct from tokenA.
  useEffect(() => {
    if (tokenBSymbol && tokenBSymbol === tokenASymbol) {
      setTokenBSymbol("");
    }
  }, [tokenASymbol, tokenBSymbol]);

  // If current fee is no longer available for the selected pair, reset it.
  useEffect(() => {
    if (fee !== null && !availableFees.includes(fee)) {
      setFee(availableFees[0] ?? null);
    } else if (fee === null && availableFees.length > 0) {
      setFee(availableFees[0]);
    }
  }, [availableFees, fee]);

  const pairUnsupported =
    Boolean(tokenASymbol && tokenBSymbol) && availableFees.length === 0;

  async function loadMe() {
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
  }

  useEffect(() => {
    void loadMe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit() {
    setBusy(true);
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
      const tokenAInfo = getTokenBySymbol(meChainId, tokenASymbol);
      const tokenBInfo = getTokenBySymbol(meChainId, tokenBSymbol);
      if (!tokenAInfo || !tokenBInfo) {
        setActionMsg(t("positions.new.unknownToken"));
        return;
      }

      const [token0, token1] = sortTokensLowercase(tokenAInfo.address, tokenBInfo.address);
      // After sorting, align amountA/amountB with token0/token1.
      const aIsToken0 = token0.toLowerCase() === tokenAInfo.address.toLowerCase();
      const amount0Desired = aIsToken0 ? amountADesired : amountBDesired;
      const amount1Desired = aIsToken0 ? amountBDesired : amountADesired;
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
          tickLower,
          tickUpper,
          amount0Desired,
          amount1Desired,
          amount0Min,
          amount1Min,
          swap: hasSwap
            ? {
                tokenIn: swapTokenIn,
                tokenOut: swapTokenOut,
                router: swapRouter,
                fee: swapFee,
                amountIn: swapAmountIn,
                amountOutMin: swapAmountOutMin,
              }
            : undefined,
        }),
      });
      if (!prep.ok) {
        setActionMsg(await readApiErrorBody(prep));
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

      const calls = plan.calls;

      let txHashes: string[] = [];

      if (plan.mode === "wc") {
        for (const call of calls) {
          const txHash = await sendWcTransaction(call);
          txHashes.push(txHash);
          const notify = await apiFetch("/tx/notify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ txHash, chainId: call.chainId }),
          });
          if (!notify.ok) break;
        }
      } else {
        const exec = await apiFetch("/positions/mint/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ calls }),
        });
        if (!exec.ok) {
          setActionMsg(await readApiErrorBody(exec));
          return;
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
      }

      // Wait a bit for mint to land (otherwise discover may return 0).
      await new Promise((r) => setTimeout(r, 10_000));

      const disc = await apiFetch("/positions/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chainId: meChainId, address: executorAddress }),
      });
      if (!disc.ok) {
        setActionMsg(
          `${txHashes[txHashes.length - 1] ?? ""} — minted, but discover failed: ${await readApiErrorBody(disc)}`,
        );
        return;
      }
      setActionMsg(`${t("positions.detail.txSent")}: ${txHashes[txHashes.length - 1] ?? "unknown"}`);
      navigate("/positions");
    } finally {
      setBusy(false);
    }
  }

  const canSubmit =
    !busy &&
    Boolean(tokenASymbol) &&
    Boolean(tokenBSymbol) &&
    fee !== null &&
    !pairUnsupported;

  return (
    <div>
      <h2>{t("positions.new.title")}</h2>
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
                {token.symbol}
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
                {token.symbol}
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
            disabled={availableFees.length === 0}
          >
            <option value="">{t("positions.new.selectFee")}</option>
            {availableFees.map((tier) => (
              <option key={tier} value={String(tier)}>
                {(tier / 10_000).toFixed(4).replace(/\.?0+$/, "")}% ({tier})
              </option>
            ))}
          </select>
        </label>
        {pairUnsupported ? (
          <p className="muted">{t("positions.new.pairUnsupported")}</p>
        ) : null}

        <label className="stack">
          <span className="muted">TickLower / TickUpper</span>
          <div className="row">
            <input
              value={String(tickLower)}
              onChange={(e) => setTickLower(Number(e.target.value))}
            />
            <input
              value={String(tickUpper)}
              onChange={(e) => setTickUpper(Number(e.target.value))}
            />
          </div>
        </label>
        <label className="stack">
          <span className="muted">
            {t("positions.new.amountA")} / {t("positions.new.amountB")}
          </span>
          <div className="row">
            <input
              value={amountADesired}
              onChange={(e) => setAmountADesired(e.target.value)}
              placeholder={tokenASymbol || "A"}
            />
            <input
              value={amountBDesired}
              onChange={(e) => setAmountBDesired(e.target.value)}
              placeholder={tokenBSymbol || "B"}
            />
          </div>
        </label>

        <details>
          <summary className="muted">Optional swap before mint</summary>
          <label className="stack">
            <span className="muted">Swap tokenIn</span>
            <input
              value={swapTokenIn}
              onChange={(e) => setSwapTokenIn(e.target.value)}
              placeholder="0x..."
            />
          </label>
          <label className="stack">
            <span className="muted">Swap tokenOut</span>
            <input
              value={swapTokenOut}
              onChange={(e) => setSwapTokenOut(e.target.value)}
              placeholder="0x..."
            />
          </label>
          <label className="stack">
            <span className="muted">Swap router</span>
            <input
              value={swapRouter}
              onChange={(e) => setSwapRouter(e.target.value)}
              placeholder="0x..."
            />
          </label>
          <label className="stack">
            <span className="muted">Swap fee</span>
            <input
              value={String(swapFee)}
              onChange={(e) => setSwapFee(Number(e.target.value))}
              inputMode="numeric"
            />
          </label>
          <label className="stack">
            <span className="muted">Swap amountIn</span>
            <input value={swapAmountIn} onChange={(e) => setSwapAmountIn(e.target.value)} />
          </label>
          <label className="stack">
            <span className="muted">Swap amountOutMin</span>
            <input
              value={swapAmountOutMin}
              onChange={(e) => setSwapAmountOutMin(e.target.value)}
            />
          </label>
        </details>

        <button
          type="button"
          className="primary"
          disabled={!canSubmit}
          onClick={() => void submit()}
        >
          {busy ? "Working..." : "Mint"}
        </button>
        {actionMsg ? <p className="muted">{actionMsg}</p> : null}
      </div>
    </div>
  );
}
