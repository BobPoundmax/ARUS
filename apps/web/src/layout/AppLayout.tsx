import { NavLink, Outlet } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useTelegram } from "../hooks/useTelegram";

const CHAINS: { id: number; symbol: string }[] = [
  { id: 1, symbol: "ETH" },
  { id: 8453, symbol: "ETH" },
  { id: 10, symbol: "ETH" },
  { id: 42161, symbol: "ETH" },
  { id: 137, symbol: "MATIC" },
];

export function AppLayout() {
  const { t, i18n } = useTranslation();
  const { user } = useTelegram();
  const chainId = 8453;
  const native = CHAINS.find((c) => c.id === chainId)?.symbol ?? "?";

  return (
    <div className="app-shell">
      <header className="app-header">
        <NavLink className="logo" to="/positions">
          {t("header.brand")}
        </NavLink>
        <nav className="app-nav">
          <NavLink
            to="/positions"
            className={({ isActive }) => (isActive ? "active" : "")}
          >
            {t("nav.positions")}
          </NavLink>
          <NavLink
            to="/settings"
            className={({ isActive }) => (isActive ? "active" : "")}
          >
            {t("nav.settings")}
          </NavLink>
        </nav>
      </header>
      <div className="card row" style={{ margin: "0.5rem 1rem 0", border: "none" }}>
        <div>
          <div className="muted">{t("header.chain")}</div>
          <strong>{chainId}</strong> ({native})
        </div>
        <div style={{ textAlign: "right" }}>
          <div className="muted">{t("header.balance")}</div>
          <strong>—</strong>
        </div>
      </div>
      {user && (
        <div className="muted" style={{ padding: "0 1rem" }}>
          {t("settings.telegram")}: @{user.username ?? user.id}
        </div>
      )}
      <main className="app-main">
        <Outlet />
      </main>
      <div style={{ padding: "0.75rem 1rem", fontSize: "0.75rem" }} className="muted">
        <label>
          {t("settings.language")}{" "}
          <select
            value={i18n.language.startsWith("ru") ? "ru" : "en"}
            onChange={(e) => void i18n.changeLanguage(e.target.value)}
          >
            <option value="en">English</option>
            <option value="ru">Русский</option>
          </select>
        </label>
      </div>
    </div>
  );
}
