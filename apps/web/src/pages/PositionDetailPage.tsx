import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { MOCK_POSITIONS } from "../mock/positions";

export function PositionDetailPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const p = MOCK_POSITIONS.find((x) => x.id === id);

  if (!p) {
    return <p className="muted">Not found (mock)</p>;
  }

  return (
    <div className="stack">
      <h2>{t("positions.detail.title")}</h2>
      <div className="card">
        <strong>
          {p.pair} · {p.label}
        </strong>
        <div className="muted">chain {p.chainId}</div>
      </div>
      <div className="row">
        <button type="button" className="primary" disabled>
          {t("positions.detail.sync")}
        </button>
        <button type="button" disabled>
          {t("positions.detail.rebalance")}
        </button>
      </div>
      <div className="row">
        <button type="button" disabled>
          {t("positions.detail.collect")}
        </button>
        <button type="button" disabled>
          {t("positions.detail.close")}
        </button>
      </div>
    </div>
  );
}
