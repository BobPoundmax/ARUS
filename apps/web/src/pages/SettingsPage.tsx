import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTelegram } from "../hooks/useTelegram";
import {
  apiFetch,
  notifyNativeBalanceRefresh,
  readApiErrorBody,
  refreshNativeBalance,
} from "../lib/api";

type MeWallet = { mode: string; executorAddress: string } | null;
type MeProfile = { uiDefaultChainId?: number } | null;

export function SettingsPage() {
  const { t } = useTranslation();
  const { user } = useTelegram();
  const [pk, setPk] = useState("");
  const [pkAccepted, setPkAccepted] = useState(false);
  const [pkStatus, setPkStatus] = useState<string | null>(null);
  const [wallet, setWallet] = useState<MeWallet>(null);
  const [meLoading, setMeLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const refreshMe = useCallback(async () => {
    setMeLoading(true);
    try {
      const res = await apiFetch("/me");
      if (!res.ok) {
        setWallet(null);
        return { wallet: null as MeWallet, chainId: 8453 };
      }
      const data = (await res.json()) as { wallet: MeWallet; profile: MeProfile };
      setWallet(data.wallet);
      return { wallet: data.wallet, chainId: data.profile?.uiDefaultChainId ?? 8453 };
    } finally {
      setMeLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  async function submitPk() {
    setPkStatus(null);
    setBusy(true);
    try {
      const res = await apiFetch("/wallet/pk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ privateKey: pk }),
      });
      if (!res.ok) {
        setPkStatus(await readApiErrorBody(res));
        return;
      }
      setPkStatus(t("settings.pkSaved"));
      setPk("");
      const me = await refreshMe();
      if (me?.wallet) {
        try {
          await refreshNativeBalance(me.chainId);
        } catch {
          // Keep wallet saved status even if balance refresh is temporarily unavailable.
        }
      }
      notifyNativeBalanceRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function disconnectPk() {
    setPkStatus(null);
    setBusy(true);
    try {
      const res = await apiFetch("/wallet/pk", { method: "DELETE" });
      if (!res.ok) {
        setPkStatus(await readApiErrorBody(res));
        return;
      }
      await refreshMe();
      notifyNativeBalanceRefresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <h2>{t("settings.title")}</h2>

      <div className="card stack">
        <div className="muted">{t("settings.wallet")}</div>
        {meLoading ? (
          <p className="muted">{t("settings.walletLoading")}</p>
        ) : wallet ? (
          <div className="stack">
            <div>
              <span className="muted">{t("settings.walletMode")}: </span>
              <strong>{wallet.mode}</strong>
            </div>
            <div>
              <span className="muted">{t("settings.walletAddress")}: </span>
              <code style={{ wordBreak: "break-all" }}>{wallet.executorAddress}</code>
            </div>
            {wallet.mode === "pk" && (
              <button type="button" disabled={busy} onClick={() => void disconnectPk()}>
                {t("settings.pkDisconnect")}
              </button>
            )}
          </div>
        ) : (
          <p className="muted">{t("settings.walletNone")}</p>
        )}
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
            disabled={!pkAccepted || busy}
          />
        </label>
        <button
          type="button"
          className="primary"
          disabled={!pkAccepted || !pk || busy}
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
