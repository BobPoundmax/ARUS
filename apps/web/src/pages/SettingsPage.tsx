import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useTelegram } from "../hooks/useTelegram";
import { apiFetch } from "../lib/api";

export function SettingsPage() {
  const { t } = useTranslation();
  const { user } = useTelegram();
  const [pk, setPk] = useState("");
  const [pkAccepted, setPkAccepted] = useState(false);
  const [pkStatus, setPkStatus] = useState<string | null>(null);

  async function submitPk() {
    setPkStatus(null);
    const res = await apiFetch("/wallet/pk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ privateKey: pk }),
    });
    if (!res.ok) {
      setPkStatus(await res.text());
      return;
    }
    setPkStatus("ok");
    setPk("");
  }

  return (
    <div className="stack">
      <h2>{t("settings.title")}</h2>

      <div className="card">
        <div className="muted">{t("settings.wallet")}</div>
        <p>
          <button type="button" disabled className="primary">
            {t("settings.wc")}
          </button>
        </p>
      </div>

      <div className="warning-box">
        <strong>{t("settings.pkWarningTitle")}</strong>
        <p style={{ margin: "0.5rem 0" }}>{t("settings.pkWarningBody")}</p>
        <label>
          <input
            type="checkbox"
            checked={pkAccepted}
            onChange={(e) => setPkAccepted(e.target.checked)}
          />
          <span>{t("settings.pkConfirm")}</span>
        </label>
      </div>

      <div className="card stack">
        <label className="stack">
          <span className="muted">{t("settings.pk")}</span>
          <input
            type="password"
            autoComplete="off"
            placeholder="0x…"
            value={pk}
            onChange={(e) => setPk(e.target.value)}
            disabled={!pkAccepted}
          />
        </label>
        <button
          type="button"
          className="primary"
          disabled={!pkAccepted || !pk}
          onClick={() => void submitPk()}
        >
          {t("settings.pkSubmit")}
        </button>
        {pkStatus && <p className="muted">{pkStatus}</p>}
      </div>

      {user && (
        <p className="muted">
          {t("settings.telegram")}: {user.first_name} (id {user.id})
        </p>
      )}
    </div>
  );
}
