import { execSync } from "node:child_process";

const ci =
  process.env.CI === "true" ||
  process.env.CI === "1" ||
  Boolean(process.env.RENDER) ||
  process.env.HUSKY === "0";

// #region agent log
fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "6069c2" },
  body: JSON.stringify({
    sessionId: "6069c2",
    runId: "prepare",
    hypothesisId: "H1-H4",
    location: "scripts/husky-prepare.mjs:entry",
    message: "prepare script env",
    data: {
      ci,
      CI: process.env.CI ?? null,
      RENDER: process.env.RENDER ?? null,
      HUSKY: process.env.HUSKY ?? null,
      NODE_ENV: process.env.NODE_ENV ?? null,
    },
    timestamp: Date.now(),
  }),
}).catch(() => {});
// #endregion

if (ci) {
  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "6069c2" },
    body: JSON.stringify({
      sessionId: "6069c2",
      runId: "prepare",
      hypothesisId: "H3",
      location: "scripts/husky-prepare.mjs:skip-ci",
      message: "skipping husky in CI/CD",
      data: {},
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion
  process.exit(0);
}

try {
  execSync("husky", { stdio: "inherit" });
  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "6069c2" },
    body: JSON.stringify({
      sessionId: "6069c2",
      runId: "prepare",
      hypothesisId: "H2",
      location: "scripts/husky-prepare.mjs:husky-ok",
      message: "husky ran successfully",
      data: {},
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion
} catch (err) {
  // #region agent log
  fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "6069c2" },
    body: JSON.stringify({
      sessionId: "6069c2",
      runId: "prepare",
      hypothesisId: "H1-H2",
      location: "scripts/husky-prepare.mjs:husky-fail",
      message: "husky not available",
      data: { error: err instanceof Error ? err.message : String(err) },
      timestamp: Date.now(),
    }),
  }).catch(() => {});
  // #endregion
  process.exit(0);
}
