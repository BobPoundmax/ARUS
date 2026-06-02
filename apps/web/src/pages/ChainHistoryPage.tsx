import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChainHistoryPositionCard } from "../components/ChainHistoryPositionCard";
import { apiFetch, readApiErrorBody } from "../lib/api";
import { parseChainHistoryResponse, removeSegmentFromGroups } from "../lib/chainHistoryDisplay";
import type { PositionChainHistoryGroup } from "../types/chainHistory";

export function ChainHistoryPage() {
  const { t } = useTranslation();
  const [positions, setPositions] = useState<PositionChainHistoryGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [chainFilter, setChainFilter] = useState<number | "all">("all");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch("/positions/chain-history");
      if (!res.ok) {
        setError(await readApiErrorBody(res));
        return;
      }
      const data = await res.json();
      setPositions(parseChainHistoryResponse(data));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const chainIds = useMemo(() => {
    const ids = new Set<number>();
    for (const p of positions) ids.add(p.chainId);
    return [...ids].sort((a, b) => a - b);
  }, [positions]);

  const filtered = useMemo(() => {
    if (chainFilter === "all") return positions;
    return positions.filter((p) => p.chainId === chainFilter);
  }, [positions, chainFilter]);

  async function deleteSegment(positionId: string, segmentIndex: number) {
    const key = `${positionId}:${segmentIndex}`;
    if (busyKey) return;
    if (!window.confirm(t("chainHistory.deleteConfirm"))) return;
    setBusyKey(key);
    try {
      const res = await apiFetch(
        `/positions/${encodeURIComponent(positionId)}/chain-history/segments/${segmentIndex}`,
        { method: "DELETE" },
      );
      if (!res.ok) {
        setError(await readApiErrorBody(res));
        return;
      }
      setPositions((prev) => removeSegmentFromGroups(prev, positionId, segmentIndex));
      void load();
    } finally {
      setBusyKey(null);
    }
  }

  async function stopRecovery(positionId: string) {
    if (busyKey) return;
    if (!window.confirm(t("chainHistory.stopRecoveryConfirm"))) return;
    setBusyKey(positionId);
    try {
      const res = await apiFetch(`/positions/${encodeURIComponent(positionId)}/stop-recovery`, {
        method: "POST",
      });
      if (!res.ok) {
        setError(await readApiErrorBody(res));
        return;
      }
      void load();
    } finally {
      setBusyKey(null);
    }
  }

  async function deletePosition(positionId: string) {
    if (busyKey) return;
    if (!window.confirm(t("chainHistory.deletePositionConfirm"))) return;
    setBusyKey(positionId);
    try {
      const res = await apiFetch(`/positions/${encodeURIComponent(positionId)}/archive`, {
        method: "POST",
      });
      if (!res.ok) {
        setError(await readApiErrorBody(res));
        return;
      }
      setPositions((prev) => prev.filter((p) => p.positionId !== positionId));
    } finally {
      setBusyKey(null);
    }
  }

  async function retryRecovery(positionId: string) {
    if (busyKey) return;
    setBusyKey(positionId);
    try {
      const res = await apiFetch(`/positions/${encodeURIComponent(positionId)}/retry-recovery`, {
        method: "POST",
      });
      if (!res.ok) {
        setError(await readApiErrorBody(res));
        return;
      }
      void load();
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="stack">
      <h1>{t("chainHistory.title")}</h1>
      <p className="muted">{t("chainHistory.subtitle")}</p>

      <div className="row">
        <label className="muted">
          {t("chainHistory.filterChain")}
          <select
            value={chainFilter === "all" ? "all" : String(chainFilter)}
            onChange={(e) => {
              const v = e.target.value;
              setChainFilter(v === "all" ? "all" : Number(v));
            }}
          >
            <option value="all">{t("chainHistory.allChains")}</option>
            {chainIds.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
        <button type="button" disabled={loading} onClick={() => void load()}>
          {t("chainHistory.reload")}
        </button>
      </div>

      {loading ? <p className="muted">{t("chainHistory.loading")}</p> : null}
      {error ? <p className="muted">{error}</p> : null}

      {!loading && filtered.length === 0 ? (
        <p className="muted">{t("chainHistory.empty")}</p>
      ) : (
        <div className="chain-history-list">
          {filtered.map((position) => (
            <ChainHistoryPositionCard
              key={position.positionId}
              position={position}
              busyKey={busyKey}
              onDeleteSegment={(positionId, segmentIndex) =>
                void deleteSegment(positionId, segmentIndex)
              }
              onStopRecovery={(positionId) => void stopRecovery(positionId)}
              onDeletePosition={(positionId) => void deletePosition(positionId)}
              onRetryRecovery={(positionId) => void retryRecovery(positionId)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
