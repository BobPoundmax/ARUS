import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { apiFetch, readApiErrorBody } from "../lib/api";
import { sendWcTransaction } from "../lib/walletconnect";

export function PositionNewPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const [busy, setBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const [meChainId, setMeChainId] = useState<number>(8453);
  const [executorAddress, setExecutorAddress] = useState<string | null>(null);

  const [token0, setToken0] = useState("");
  const [token1, setToken1] = useState("");
  const [fee, setFee] = useState<number>(500);
  const [tickLower, setTickLower] = useState<number>(-60000);
  const [tickUpper, setTickUpper] = useState<number>(60000);
  const [amount0Desired, setAmount0Desired] = useState<string>("0");
  const [amount1Desired, setAmount1Desired] = useState<string>("0");
  // For MVP: keep mins at 0; UI can be extended later.
  const [amount0Min] = useState<string>("0");
  const [amount1Min] = useState<string>("0");

  const [swapTokenIn, setSwapTokenIn] = useState("");
  const [swapTokenOut, setSwapTokenOut] = useState("");
  const [swapRouter, setSwapRouter] = useState("");
  const [swapFee, setSwapFee] = useState<number>(500);
  const [swapAmountIn, setSwapAmountIn] = useState<string>("0");
  const [swapAmountOutMin, setSwapAmountOutMin] = useState<string>("0");

  const hasSwap = useMemo(() => Boolean(swapTokenIn && swapTokenOut && swapRouter), [swapTokenIn, swapTokenOut, swapRouter]);

  async function loadMe() {
    setActionMsg(null);
    const res = await apiFetch("/me");
    if (!res.ok) {
      setExecutorAddress(null);
      return;
    }
    const data = (await res.json()) as { wallet: { executorAddress: string } | null; profile?: { uiDefaultChainId?: number } | null };
    setMeChainId(data.profile?.uiDefaultChainId ?? 8453);
    setExecutorAddress(data.wallet?.executorAddress ?? null);
  }

  // Load once (no dependency on form)
  useEffect(() => {
    void loadMe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit() {
    setBusy(true);
    setActionMsg(null);
    try {
      if (!executorAddress) {
        setActionMsg("No wallet connected");
        return;
      }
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
        | { mode: "wc"; chainId: number; calls: Array<{ chainId: number; to: string; data: string; value: string }> }
        | { mode: "pk"; chainId: number; calls: Array<{ chainId: number; to: string; data: string; value: string }> };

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

        // Best-effort audit linkage.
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
        setActionMsg(`${txHashes[txHashes.length - 1] ?? ""} — minted, but discover failed: ${await readApiErrorBody(disc)}`);
        return;
      }
      setActionMsg(`${t("positions.detail.txSent")}: ${txHashes[txHashes.length - 1] ?? "unknown"}`);
      navigate("/positions");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h2>{t("positions.new.title")}</h2>
      <p className="muted">{t("positions.new.placeholder")}</p>

      <div className="card stack" style={{ marginTop: "0.75rem" }}>
        <label className="stack">
          <span className="muted">Token0</span>
          <input value={token0} onChange={(e) => setToken0(e.target.value)} placeholder="0x..." />
        </label>
        <label className="stack">
          <span className="muted">Token1</span>
          <input value={token1} onChange={(e) => setToken1(e.target.value)} placeholder="0x..." />
        </label>
        <label className="stack">
          <span className="muted">Fee</span>
          <input
            value={String(fee)}
            onChange={(e) => setFee(Number(e.target.value))}
            inputMode="numeric"
          />
        </label>
        <label className="stack">
          <span className="muted">TickLower / TickUpper</span>
          <div className="row">
            <input value={String(tickLower)} onChange={(e) => setTickLower(Number(e.target.value))} />
            <input value={String(tickUpper)} onChange={(e) => setTickUpper(Number(e.target.value))} />
          </div>
        </label>
        <label className="stack">
          <span className="muted">Amount0Desired / Amount1Desired</span>
          <div className="row">
            <input value={amount0Desired} onChange={(e) => setAmount0Desired(e.target.value)} />
            <input value={amount1Desired} onChange={(e) => setAmount1Desired(e.target.value)} />
          </div>
        </label>

        <details>
          <summary className="muted">Optional swap before mint</summary>
          <label className="stack">
            <span className="muted">Swap tokenIn</span>
            <input value={swapTokenIn} onChange={(e) => setSwapTokenIn(e.target.value)} placeholder="0x..." />
          </label>
          <label className="stack">
            <span className="muted">Swap tokenOut</span>
            <input value={swapTokenOut} onChange={(e) => setSwapTokenOut(e.target.value)} placeholder="0x..." />
          </label>
          <label className="stack">
            <span className="muted">Swap router</span>
            <input value={swapRouter} onChange={(e) => setSwapRouter(e.target.value)} placeholder="0x..." />
          </label>
          <label className="stack">
            <span className="muted">Swap fee</span>
            <input value={String(swapFee)} onChange={(e) => setSwapFee(Number(e.target.value))} inputMode="numeric" />
          </label>
          <label className="stack">
            <span className="muted">Swap amountIn</span>
            <input value={swapAmountIn} onChange={(e) => setSwapAmountIn(e.target.value)} />
          </label>
          <label className="stack">
            <span className="muted">Swap amountOutMin</span>
            <input value={swapAmountOutMin} onChange={(e) => setSwapAmountOutMin(e.target.value)} />
          </label>
        </details>

        <button type="button" className="primary" disabled={busy} onClick={() => void submit()}>
          {busy ? "Working..." : "Mint"}
        </button>
        {actionMsg ? <p className="muted">{actionMsg}</p> : null}
      </div>
    </div>
  );
}
