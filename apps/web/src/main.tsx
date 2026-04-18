import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import "./i18n";
import "./styles.css";

const queryClient = new QueryClient();

// #region agent log
fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "2afcf7" },
  body: JSON.stringify({
    sessionId: "2afcf7",
    runId: "repro-2",
    hypothesisId: "H7",
    location: "main.tsx:boot",
    message: "app boot",
    data: {
      pathname: typeof window !== "undefined" ? window.location.pathname : "",
      hashLen: typeof window !== "undefined" ? window.location.hash.length : 0,
      searchLen: typeof window !== "undefined" ? window.location.search.length : 0,
      referrer: typeof document !== "undefined" ? document.referrer.slice(0, 80) : "",
    },
    timestamp: Date.now(),
  }),
}).catch(() => {});
// #endregion

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
