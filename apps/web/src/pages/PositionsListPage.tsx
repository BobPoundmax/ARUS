import { Link } from "react-router-dom";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../lib/api";

type ApiPosition = {
  id: string;
  chainId: number;
  nftTokenId: string;
  label: string | null;
  status: string;
};

export function PositionsListPage() {
  const { t } = useTranslation();
  const [positions, setPositions] = useState<ApiPosition[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await apiFetch("/positions");
      if (cancelled) return;
      if (!res.ok) {
        setPositions([]);
        setLoading(false);
        return;
      }
      const data = (await res.json()) as { positions: ApiPosition[] };
      if (!cancelled) {
        setPositions(data.positions);
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div>
      <div className="row" style={{ marginBottom: "0.75rem" }}>
        <h2 style={{ margin: 0 }}>{t("positions.list.title")}</h2>
        <Link to="/positions/new">
          <button type="button" className="primary">
            {t("positions.list.new")}
          </button>
        </Link>
      </div>
      <button type="button" disabled className="primary" style={{ marginBottom: "1rem" }}>
        {t("positions.list.refresh")}
      </button>
      {loading ? (
        <p className="muted">{t("positions.list.loading")}</p>
      ) : positions.length === 0 ? (
        <p className="muted">{t("positions.list.empty")}</p>
      ) : (
        <ul className="stack" style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {positions.map((p) => (
            <li key={p.id}>
              <Link
                to={`/positions/${p.id}`}
                style={{ textDecoration: "none", color: "inherit" }}
              >
                <div className="card row">
                  <div>
                    <strong>NFT #{p.nftTokenId}</strong>
                    <div className="muted">
                      {p.label ? `${p.label} · ` : ""}chain {p.chainId}
                    </div>
                  </div>
                  <span className="pill">{p.status}</span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
