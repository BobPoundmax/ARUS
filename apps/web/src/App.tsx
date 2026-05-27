import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useTelegram } from "./hooks/useTelegram";
import { useTelegramSession } from "./hooks/useTelegramSession";
import { ACCESS_RESTRICTED_EVENT } from "./lib/api";
import { AppLayout } from "./layout/AppLayout";
import { PositionsListPage } from "./pages/PositionsListPage";
import { PositionNewPage } from "./pages/PositionNewPage";
import { PositionDetailPage } from "./pages/PositionDetailPage";
import { SettingsPage } from "./pages/SettingsPage";
import { BillingPage } from "./pages/BillingPage";
import { ChainHistoryPage } from "./pages/ChainHistoryPage";

function AccessRestrictedScreen() {
  const { t } = useTranslation();
  return (
    <div className="access-restricted-screen">
      <div className="access-restricted-inner">
        <h1>{t("access.restrictedTitle")}</h1>
        <p>{t("access.restrictedBody")}</p>
      </div>
    </div>
  );
}

function AccessGate({ children }: { children: React.ReactNode }) {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const on = () => setBlocked(true);
    window.addEventListener(ACCESS_RESTRICTED_EVENT, on);
    return () => window.removeEventListener(ACCESS_RESTRICTED_EVENT, on);
  }, []);
  if (blocked) return <AccessRestrictedScreen />;
  return children;
}

function RedirectLegacyPositionDetail() {
  const { id } = useParams();
  if (!id) return <Navigate to="/positions" replace />;
  return <Navigate to={`/positions/${id}`} replace />;
}

let debugAppMountSeq = 0;

export default function App() {
  const { initData } = useTelegram();
  useTelegramSession(initData);
  useEffect(() => {
    debugAppMountSeq += 1;
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "2190e9" },
      body: JSON.stringify({
        sessionId: "2190e9",
        location: "App.tsx:mount",
        message: "app_mount",
        data: { seq: debugAppMountSeq, path: window.location.pathname, hasInitData: !!initData },
        timestamp: Date.now(),
        hypothesisId: "H3",
      }),
    }).catch(() => {});
    // #endregion
  }, [initData]);
  return (
    <AccessGate>
      <Routes>
        <Route element={<AppLayout />}>
          <Route path="/" element={<Navigate to="/positions" replace />} />
          <Route path="/positions" element={<PositionsListPage />} />
          <Route path="/positions/new" element={<PositionNewPage />} />
          <Route path="/positions/:id" element={<PositionDetailPage />} />
          <Route path="/position" element={<Navigate to="/positions" replace />} />
          <Route path="/position/:id" element={<RedirectLegacyPositionDetail />} />
          <Route path="/chain-history" element={<ChainHistoryPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/billing" element={<BillingPage />} />
        </Route>
      </Routes>
    </AccessGate>
  );
}
