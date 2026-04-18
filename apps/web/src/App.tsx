import { useEffect } from "react";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { useTelegram } from "./hooks/useTelegram";
import { useTelegramSession } from "./hooks/useTelegramSession";
import { AppLayout } from "./layout/AppLayout";
import { PositionsListPage } from "./pages/PositionsListPage";
import { PositionNewPage } from "./pages/PositionNewPage";
import { PositionDetailPage } from "./pages/PositionDetailPage";
import { SettingsPage } from "./pages/SettingsPage";

function RedirectLegacyPositionDetail() {
  const { id } = useParams();
  if (!id) return <Navigate to="/positions" replace />;
  return <Navigate to={`/positions/${id}`} replace />;
}

export default function App() {
  const { initData } = useTelegram();
  const loc = useLocation();
  useTelegramSession(initData);
  useEffect(() => {
    // #region agent log
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "2afcf7" },
      body: JSON.stringify({
        sessionId: "2afcf7",
        runId: "repro-1",
        hypothesisId: "H5",
        location: "App.tsx:location",
        message: "route",
        data: { pathname: loc.pathname, search: loc.search },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
    // #endregion
  }, [loc.pathname, loc.search]);
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<Navigate to="/positions" replace />} />
        <Route path="/positions" element={<PositionsListPage />} />
        <Route path="/positions/new" element={<PositionNewPage />} />
        <Route path="/positions/:id" element={<PositionDetailPage />} />
        <Route path="/position" element={<Navigate to="/positions" replace />} />
        <Route path="/position/:id" element={<RedirectLegacyPositionDetail />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
    </Routes>
  );
}
