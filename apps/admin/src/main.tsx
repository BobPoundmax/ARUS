import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { apiFetch, readApiErrorBody } from "./lib/api";
import { copyToClipboard } from "./lib/copy";
import { useAdminGate } from "./hooks/useAdminGate";
import { useTelegram } from "./hooks/useTelegram";
import "./styles.css";

const MAIN_MINI_APP_BOT = "https://t.me/arus_pool_bot";

const queryClient = new QueryClient();

type AdminUserRow = {
  userId: string;
  telegramId: number;
  telegramUsername: string | null;
  bannedAt: string | null;
  usdCreditBalance: string;
  automatedPositionCount: number;
  wallet: {
    mode: string;
    executorAddress: string;
    encPayload: string | null;
  } | null;
};

const ENC_PREVIEW_LEN = 24;

function shortAddress(addr: string): string {
  if (addr.length <= 14) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function encPreview(payload: string): string {
  if (payload.length <= ENC_PREVIEW_LEN) return payload;
  return `${payload.slice(0, ENC_PREVIEW_LEN)}…`;
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);

  const handleCopy = async () => {
    const ok = await copyToClipboard(text);
    setFeedback(ok ? "copied" : "failed");
    window.setTimeout(() => setFeedback(null), 1500);
  };

  return (
    <span className="admin-kv-value-row">
      {feedback === "copied" ? <span className="admin-copy-feedback">Copied</span> : null}
      {feedback === "failed" ? <span className="admin-error">Failed</span> : null}
      <button type="button" className="admin-copy-btn" onClick={() => void handleCopy()} disabled={!text}>
        {label}
      </button>
    </span>
  );
}

function AdminUserCard({
  user,
  banPending,
  onBanToggle,
  onAdjustBalance,
}: {
  user: AdminUserRow;
  banPending: boolean;
  onBanToggle: () => void;
  onAdjustBalance: () => void;
}) {
  const executor = user.wallet?.executorAddress ?? null;
  const encPayload = user.wallet?.encPayload ?? null;

  return (
    <article className="admin-user-card">
      <header className="admin-user-card-header">
        <h2 className="admin-user-card-title">
          {user.telegramUsername ? (
            <>
              @{user.telegramUsername}
              <span className="admin-user-card-subtitle"> · ID {user.telegramId}</span>
            </>
          ) : (
            <>TG {user.telegramId}</>
          )}
        </h2>
        {user.bannedAt ? <span className="admin-tag">banned</span> : null}
      </header>

      <div className="admin-user-fields">
        <div className="admin-kv-row">
          <span className="admin-kv-label">Credits</span>
          <span className="admin-kv-value">{user.usdCreditBalance}</span>
        </div>
        <div className="admin-kv-row">
          <span className="admin-kv-label">Auto positions</span>
          <span className="admin-kv-value">{user.automatedPositionCount}</span>
        </div>
        <div className="admin-kv-row">
          <span className="admin-kv-label">Executor</span>
          <span className="admin-kv-value">
            {executor ? (
              <span className="admin-kv-value-row">
                <span className="admin-mono" title={executor}>
                  {shortAddress(executor)}
                </span>
                <CopyButton text={executor} />
              </span>
            ) : (
              "—"
            )}
          </span>
        </div>

        {encPayload ? (
          <details className="admin-enc-details">
            <summary className="admin-enc-summary">
              <span className="admin-kv-label">PK enc</span>
              <span className="admin-mono admin-enc-preview">{encPreview(encPayload)}</span>
              <span className="admin-enc-hint">Tap to expand</span>
            </summary>
            <div className="admin-enc-expanded">
              <pre className="admin-mono admin-enc-block">{encPayload}</pre>
              <CopyButton text={encPayload} />
            </div>
          </details>
        ) : (
          <div className="admin-kv-row">
            <span className="admin-kv-label">PK enc</span>
            <span className="admin-kv-value">—</span>
          </div>
        )}
      </div>

      <div className="admin-user-actions">
        <button
          type="button"
          className="admin-btn small secondary"
          disabled={banPending}
          onClick={onBanToggle}
        >
          {user.bannedAt ? "Unban" : "Ban"}
        </button>
        <button type="button" className="admin-btn small" onClick={onAdjustBalance}>
          Adjust
        </button>
      </div>
    </article>
  );
}

function DecoyScreen() {
  return (
    <div className="admin-screen">
      <h1>ARUS</h1>
      <p className="admin-muted">
        This bot is for managing the Telegram Mini App. Use the main ARUS pool bot to open the application.
      </p>
      <a className="admin-link" href={MAIN_MINI_APP_BOT} target="_blank" rel="noreferrer">
        Open @arus_pool_bot
      </a>
    </div>
  );
}

function RestrictedScreen() {
  return (
    <div className="admin-screen">
      <h1>Access restricted</h1>
      <p className="admin-muted">Your account cannot use this panel.</p>
    </div>
  );
}

function NoTelegramScreen() {
  return (
    <div className="admin-screen">
      <h1>ARUS Admin</h1>
      <p className="admin-muted">Open this app from Telegram (Mini App) to continue.</p>
    </div>
  );
}

function BalanceModal({
  userId,
  onClose,
  onApplied,
}: {
  userId: string;
  onClose: () => void;
  onApplied: () => void;
}) {
  const [delta, setDelta] = useState("");
  const [error, setError] = useState<string | null>(null);

  const mut = useMutation({
    mutationFn: async () => {
      const idempotencyKey = crypto.randomUUID();
      const res = await apiFetch(`/admin/users/${encodeURIComponent(userId)}/balance`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delta: delta.trim(), idempotencyKey }),
      });
      if (!res.ok) throw new Error(await readApiErrorBody(res));
      return res.json();
    },
    onSuccess: () => {
      onApplied();
      onClose();
    },
    onError: (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
  });

  return (
    <div className="admin-modal-backdrop" role="presentation" onClick={onClose}>
      <div className="admin-modal" role="dialog" onClick={(e) => e.stopPropagation()}>
        <h2>Adjust balance (USD credits)</h2>
        <p className="admin-muted">Positive adds credits; negative debits. Use decimal string (e.g. 10 or -2.5).</p>
        <input
          className="admin-input"
          value={delta}
          onChange={(e) => setDelta(e.target.value)}
          placeholder="delta"
          inputMode="decimal"
          autoComplete="off"
        />
        {error ? <p className="admin-error">{error}</p> : null}
        <div className="admin-modal-actions">
          <button type="button" className="admin-btn secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="admin-btn" onClick={() => void mut.mutate()} disabled={mut.isPending}>
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}

function AdminDashboard() {
  const qc = useQueryClient();
  const [balanceUserId, setBalanceUserId] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["admin-users"],
    queryFn: async () => {
      const res = await apiFetch("/admin/users");
      if (!res.ok) throw new Error(await readApiErrorBody(res));
      return res.json() as Promise<{ users: AdminUserRow[] }>;
    },
  });

  const banMut = useMutation({
    mutationFn: async ({ userId, banned }: { userId: string; banned: boolean }) => {
      const res = await apiFetch(`/admin/users/${encodeURIComponent(userId)}/ban`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ banned }),
      });
      if (!res.ok) throw new Error(await readApiErrorBody(res));
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["admin-users"] }),
  });

  if (q.isLoading) {
    return (
      <div className="admin-screen">
        <p>Loading users…</p>
      </div>
    );
  }

  if (q.isError) {
    return (
      <div className="admin-screen">
        <p className="admin-error">{q.error instanceof Error ? q.error.message : "Error"}</p>
        <button type="button" className="admin-btn" onClick={() => void q.refetch()}>
          Retry
        </button>
      </div>
    );
  }

  const rows = q.data?.users ?? [];

  return (
    <div className="admin-dashboard">
      <header className="admin-header">
        <h1>Admin</h1>
        <p className="admin-muted">Users, credits, and automation</p>
      </header>
      <div className="admin-user-list">
        {rows.map((u) => (
          <AdminUserCard
            key={u.userId}
            user={u}
            banPending={banMut.isPending}
            onBanToggle={() => void banMut.mutate({ userId: u.userId, banned: !u.bannedAt })}
            onAdjustBalance={() => setBalanceUserId(u.userId)}
          />
        ))}
      </div>
      {balanceUserId ? (
        <BalanceModal
          userId={balanceUserId}
          onClose={() => setBalanceUserId(null)}
          onApplied={() => void qc.invalidateQueries({ queryKey: ["admin-users"] })}
        />
      ) : null}
    </div>
  );
}

function AppShell() {
  const { initData } = useTelegram();
  const gate = useAdminGate(initData);

  if (gate.status === "loading") {
    return (
      <div className="admin-screen">
        <p>Connecting…</p>
      </div>
    );
  }

  if (gate.status === "no_telegram") return <NoTelegramScreen />;
  if (gate.status === "decoy") return <DecoyScreen />;
  if (gate.status === "restricted") return <RestrictedScreen />;
  return <AdminDashboard />;
}

export default function App() {
  return <AppShell />;
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <App />
  </QueryClientProvider>,
);
