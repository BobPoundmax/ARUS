import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { apiFetch, readApiErrorBody } from "../lib/api";
import { sendWcTransaction } from "../lib/walletconnect";

type ApiPosition = {
  id: string;
  userId: string;
  chainId: number;
  nftTokenId: string;
  poolAddress: string | null;
  label: string | null;
  status: string;
  createdAt: string;
};

type PrepareWc = {
  mode: "wc";
  calls: Array<{ chainId: number; to: string; data: string; value: string }>;
};
type PreparePk = { mode: "pk"; operation: "collect" | "close" | "rebalance"; chainId: number };
type PrepareRes = PrepareWc | PreparePk;

export function PositionDetailPage() {
  const { id } = useParams();
  const { t } = useTranslation();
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

  async function enqueueSync() {
    if (!id) return;
    setBusy(true);
    setActionMsg(null);
    try {
      const res = await apiFetch(`/positions/${id}/sync`, { method: "POST" });
      if (!res.ok) {
        setActionMsg(await readApiErrorBody(res));
        return;
      }
      setActionMsg(t("positions.detail.syncQueued"));
    } finally {
      setBusy(false);
    }
  }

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

        const notify = await apiFetch("/tx/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ txHash, chainId: call.chainId }),
        });
        if (!notify.ok) {
          // Even if notification fails, the user transaction was already submitted.
          setActionMsg(`${t("positions.detail.txSent")}: ${txHash}`);
          return;
        }

        setActionMsg(`${t("positions.detail.txSent")}: ${txHash}`);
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
      setActionMsg(`${t("positions.detail.txSent")}: ${out.txHash}`);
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
          const notify = await apiFetch("/tx/notify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ txHash, chainId: call.chainId }),
          });
          if (!notify.ok) break;
        }
        setActionMsg(`${t("positions.detail.txSent")}: ${txHashes[txHashes.length - 1] ?? "unknown"}`);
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
      setActionMsg(`${t("positions.detail.txSent")}: ${out.txHashes[out.txHashes.length - 1] ?? "unknown"}`);
    } finally {
      setBusy(false);
    }
  }

  async function rebalancePosition() {
    if (!id) return;
    setBusy(true);
    setActionMsg(null);
    try {
      const prep = await apiFetch(`/positions/${id}/prepare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "rebalance" }),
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
          const notify = await apiFetch("/tx/notify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ txHash, chainId: call.chainId }),
          });
          if (!notify.ok) break;
        }
        setActionMsg(`${t("positions.detail.txSent")}: ${txHashes[txHashes.length - 1] ?? "unknown"}`);
        return;
      }

      const exec = await apiFetch(`/positions/${id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operation: "rebalance" }),
      });
      if (!exec.ok) {
        setActionMsg(await readApiErrorBody(exec));
        return;
      }
      const out = (await exec.json()) as { txHashes: string[] };
      setActionMsg(`${t("positions.detail.txSent")}: ${out.txHashes[out.txHashes.length - 1] ?? "unknown"}`);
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

  return (
    <div className="stack">
      <h2>{t("positions.detail.title")}</h2>
      <div className="card stack">
        <div className="muted">chain {position.chainId}</div>
        <div>
          <span className="muted">{t("positions.detail.nft")}: </span>
          <strong>{position.nftTokenId}</strong>
        </div>
        {position.label ? <div>{position.label}</div> : null}
        <span className="pill">{position.status}</span>
      </div>
      <div className="row">
        <button type="button" className="primary" disabled={busy} onClick={() => void enqueueSync()}>
          {t("positions.detail.sync")}
        </button>
        <button type="button" disabled={busy} onClick={() => void rebalancePosition()}>
          {t("positions.detail.rebalance")}
        </button>
      </div>
      <div className="row">
        <button type="button" disabled={busy} onClick={() => void collect()}>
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
