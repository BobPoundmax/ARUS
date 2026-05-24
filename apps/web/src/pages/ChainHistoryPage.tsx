import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { apiFetch, readApiErrorBody } from "../lib/api";

type ChainHistorySegment = {
  positionId: string;
  positionLabel: string;
  chainId: number;
  segmentIndex: number;
  nftTokenId: string;
  startedAt: string;
  endedAt: string | null;
  isActive: boolean;
  feeReturnPct: number | null;
  feeApr: number | null;
  closeReason: string | null;
};

function formatDate(iso: string): string {
  const d = Date.parse(iso);
  if (Number.isNaN(d)) return iso;
  return new Date(d).toLocaleString();
}

export function ChainHistoryPage() {
  const { t } = useTranslation();
  const [segments, setSegments] = useState<ChainHistorySegment[]>([]);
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
      const data = (await res.json()) as { segments: ChainHistorySegment[] };
      setSegments(Array.isArray(data.segments) ? data.segments : []);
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
    for (const s of segments) ids.add(s.chainId);
    return [...ids].sort((a, b) => a - b);
  }, [segments]);

  const filtered = useMemo(() => {
    if (chainFilter === "all") return segments;
    return segments.filter((s) => s.chainId === chainFilter);
  }, [segments, chainFilter]);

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
      await load();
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
        <>
          <div
            className="position-chain-table-scroll"
            tabIndex={0}
            aria-label={t("positions.detail.chainTableScrollHint")}
          >
            <table className="position-chain-table">
              <thead>
                <tr>
                  <th className="position-chain-col--sticky">{t("chainHistory.colPosition")}</th>
                  <th>{t("chainHistory.colChain")}</th>
                  <th>{t("chainHistory.colNft")}</th>
                  <th>{t("chainHistory.colStart")}</th>
                  <th>{t("chainHistory.colEnd")}</th>
                  <th>{t("chainHistory.colReason")}</th>
                  <th>{t("chainHistory.colApr")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((s) => {
                  const rowKey = `${s.positionId}-${s.segmentIndex}`;
                  return (
                    <tr key={rowKey}>
                      <td className="position-chain-col--sticky">
                        <Link to={`/positions/${s.positionId}`}>
                          {s.positionLabel || s.positionId.slice(0, 8)}
                        </Link>
                      </td>
                      <td>{s.chainId}</td>
                      <td>{s.nftTokenId}</td>
                      <td>{formatDate(s.startedAt)}</td>
                      <td>{s.endedAt ? formatDate(s.endedAt) : "—"}</td>
                      <td>{s.closeReason ?? "—"}</td>
                      <td>{s.feeApr !== null ? `${s.feeApr.toFixed(2)}%` : "—"}</td>
                      <td>
                        {!s.isActive ? (
                          <button
                            type="button"
                            disabled={busyKey === rowKey}
                            onClick={() => void deleteSegment(s.positionId, s.segmentIndex)}
                          >
                            {t("chainHistory.delete")}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="position-chain-table-scroll-hint muted">
            {t("positions.detail.chainTableScrollHint")}
          </p>
        </>
      )}

    </div>
  );
}
