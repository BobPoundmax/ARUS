import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import "./i18n";
import "./styles.css";

// #region agent log
(function () {
  const key = "arus:debug-page-load-count-2190e9";
  const count = Number(sessionStorage.getItem(key) ?? "0") + 1;
  sessionStorage.setItem(key, String(count));
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "2190e9" },
    body: JSON.stringify({
      sessionId: "2190e9",
      location: "main.tsx:boot",
      message: "full_page_load",
      data: { count, path: location.pathname, navType: nav?.type ?? "unknown" },
      timestamp: Date.now(),
      hypothesisId: "H0",
    }),
  }).catch(() => {});
  window.addEventListener("error", (e) => {
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "2190e9" },
      body: JSON.stringify({
        sessionId: "2190e9",
        location: "main.tsx:error",
        message: "window_error",
        data: { msg: e.message, filename: e.filename, lineno: e.lineno },
        timestamp: Date.now(),
        hypothesisId: "H3",
      }),
    }).catch(() => {});
  });
  window.addEventListener("unhandledrejection", (e) => {
    const reason = e.reason instanceof Error ? e.reason.message : String(e.reason);
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "2190e9" },
      body: JSON.stringify({
        sessionId: "2190e9",
        location: "main.tsx:rejection",
        message: "unhandled_rejection",
        data: { reason },
        timestamp: Date.now(),
        hypothesisId: "H3",
      }),
    }).catch(() => {});
  });
})();
// #endregion

const queryClient = new QueryClient();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
