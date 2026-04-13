import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { MOCK_POSITIONS } from "../mock/positions";

export function PositionsListPage() {
  const { t } = useTranslation();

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
      {MOCK_POSITIONS.length === 0 ? (
        <p className="muted">{t("positions.list.empty")}</p>
      ) : (
        <ul className="stack" style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {MOCK_POSITIONS.map((p) => (
            <li key={p.id}>
              <Link
                to={`/positions/${p.id}`}
                style={{ textDecoration: "none", color: "inherit" }}
              >
                <div className="card row">
                  <div>
                    <strong>{p.pair}</strong>
                    <div className="muted">
                      {p.label} · chain {p.chainId}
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
