import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { AdminUserCard } from "./AdminUserCard";
import { AdminUserDetail } from "./AdminUserDetail";
import { AdminUserFilters } from "./AdminUserFilters";
import { apiFetch, readApiErrorBody } from "./lib/api";
import { buildAdminUsersQueryPath, hasActiveAdminUsersFilters } from "./lib/adminUsersQuery";
import { useAdminGate } from "./hooks/useAdminGate";
import { useTelegram } from "./hooks/useTelegram";
import {
  ADMIN_USERS_PAGE_SIZE,
  EMPTY_ADMIN_USERS_FILTERS,
  type AdminUsersFilters,
  type AdminUsersListResponse,
} from "./types";
import "./styles.css";

const MAIN_MINI_APP_BOT = "https://t.me/arus_pool_bot";
const SEARCH_DEBOUNCE_MS = 300;

const queryClient = new QueryClient();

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
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [filters, setFilters] = useState<AdminUsersFilters>(EMPTY_ADMIN_USERS_FILTERS);
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(filters.search.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [filters.search]);

  const queryFilters = useMemo(
    () => ({
      ...filters,
      search: debouncedSearch,
    }),
    [filters, debouncedSearch],
  );

  const q = useQuery({
    queryKey: ["admin-users", queryFilters, page],
    queryFn: async () => {
      const path = buildAdminUsersQueryPath(queryFilters, page);
      const res = await apiFetch(path);
      if (!res.ok) throw new Error(await readApiErrorBody(res));
      return res.json() as Promise<AdminUsersListResponse>;
    },
  });

  useEffect(() => {
    const total = q.data?.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / ADMIN_USERS_PAGE_SIZE));
    if (page >= totalPages) {
      setPage(Math.max(0, totalPages - 1));
    }
  }, [q.data?.total, page]);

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

  const invalidateUserQueries = () => {
    void qc.invalidateQueries({ queryKey: ["admin-users"] });
    if (selectedUserId) {
      void qc.invalidateQueries({ queryKey: ["admin-user", selectedUserId] });
      void qc.invalidateQueries({ queryKey: ["admin-user-ledger", selectedUserId] });
    }
  };

  const handleFilterChange = (field: keyof AdminUsersFilters, value: string) => {
    setPage(0);
    setFilters((prev) => ({ ...prev, [field]: value }));
  };

  const handleResetFilters = () => {
    setPage(0);
    setFilters(EMPTY_ADMIN_USERS_FILTERS);
    setDebouncedSearch("");
  };

  if (selectedUserId) {
    const fallbackUser = q.data?.users.find((u) => u.userId === selectedUserId);
    return (
      <>
        <AdminUserDetail
          userId={selectedUserId}
          fallbackUser={fallbackUser}
          onBack={() => setSelectedUserId(null)}
          onAdjustBalance={() => setBalanceUserId(selectedUserId)}
        />
        {balanceUserId ? (
          <BalanceModal
            userId={balanceUserId}
            onClose={() => setBalanceUserId(null)}
            onApplied={invalidateUserQueries}
          />
        ) : null}
      </>
    );
  }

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
  const total = q.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / ADMIN_USERS_PAGE_SIZE));
  const currentPage = Math.min(page + 1, totalPages);
  const shownFrom = total === 0 ? 0 : page * ADMIN_USERS_PAGE_SIZE + 1;
  const shownTo = total === 0 ? 0 : Math.min(total, page * ADMIN_USERS_PAGE_SIZE + rows.length);

  return (
    <div className="admin-dashboard">
      <header className="admin-header">
        <h1>Admin</h1>
        <p className="admin-muted">Users, credits, and automation</p>
      </header>

      <AdminUserFilters filters={filters} onChange={handleFilterChange} onReset={handleResetFilters} />

      {rows.length === 0 ? (
        <div className="admin-empty-state">
          <p className="admin-muted">No users found.</p>
          {hasActiveAdminUsersFilters(queryFilters) ? (
            <button type="button" className="admin-btn secondary" onClick={handleResetFilters}>
              Reset filters
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <p className="admin-list-meta">
            Showing {shownFrom}–{shownTo} of {total}
          </p>
          <div className="admin-user-list">
            {rows.map((u) => (
              <AdminUserCard
                key={u.userId}
                user={u}
                banPending={banMut.isPending}
                onBanToggle={() => void banMut.mutate({ userId: u.userId, banned: !u.bannedAt })}
                onAdjustBalance={() => setBalanceUserId(u.userId)}
                onOpen={() => setSelectedUserId(u.userId)}
              />
            ))}
          </div>
        </>
      )}

      {total > 0 ? (
        <nav className="admin-pagination" aria-label="User list pagination">
          <button
            type="button"
            className="admin-btn secondary small"
            disabled={page <= 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            Back
          </button>
          <span className="admin-pagination-meta">
            Page {currentPage} of {totalPages}
          </span>
          <button
            type="button"
            className="admin-btn secondary small"
            disabled={page + 1 >= totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </nav>
      ) : null}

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
