import { Navigate, Route, Routes } from "react-router-dom";
import { useTelegram } from "./hooks/useTelegram";
import { useTelegramSession } from "./hooks/useTelegramSession";
import { AppLayout } from "./layout/AppLayout";
import { PositionsListPage } from "./pages/PositionsListPage";
import { PositionNewPage } from "./pages/PositionNewPage";
import { PositionDetailPage } from "./pages/PositionDetailPage";
import { SettingsPage } from "./pages/SettingsPage";

export default function App() {
  const { initData } = useTelegram();
  useTelegramSession(initData);
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<Navigate to="/positions" replace />} />
        <Route path="/positions" element={<PositionsListPage />} />
        <Route path="/positions/new" element={<PositionNewPage />} />
        <Route path="/positions/:id" element={<PositionDetailPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
    </Routes>
  );
}
