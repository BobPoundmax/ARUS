import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AdminUserCard, AdminUserCardTitle } from "./AdminUserCard";
import { apiFetch, readApiErrorBody } from "./lib/api";
import type { AdminUserRow, ChainHistorySegment, LedgerEntry } from "./types";

type HistoryTab = "positions" | "finance";

function formatDate(iso: string): string {
  const d = Date.parse(iso);
  if (Number.isNaN(d)) return iso;
  return new Date(d).toLocaleString();
}

const LEDGER_TYPE_LABELS: Record<string, string> = {
  crypto_deposit: "Deposit",
  promo_signup: "Promo signup",
  admin_adjust: "Admin adjust",
  relayer_gas_rebalance: "Relayer gas",
  platform_fee_manual: "Platform fee (manual)",
  platform_fee_external: "Platform fee (external)",
};

function ledgerTypeLabel(type: string): string {
  return LEDGER_TYPE_LABELS[type] ?? type;
}

function ledgerReferenceHint(reference: Record<string, unknown>): string | null {
  const keys = ["txHash", "orderId", "positionId", "jobId"] as const;
  for (const key of keys) {
    const value = reference[key];
    if (typeof value === "string" && value.length > 0) return `${key}: ${value}`;
  }
  return null;
}

function PositionsHistory({ segments, loading, error }: {
  segments: ChainHistorySegment[];
  loading: boolean;
  error: string | null;
}) {
  if (loading) return <p className="admin-muted">Loading position history…</p>;
  if (error) return <p className="admin-error">{error}</p>;
  if (segments.length === 0) return <p className="admin-muted">No position history</p>;

  return (
    <div className="admin-history-list">
      {segments.map((s) => {
        const key = `${s.positionId}-${s.segmentIndex}`;
        return (
          <article key={key} className="admin-history-item">
            <div className="admin-history-item-header">
              <span className="admin-history-item-title">
                {s.positionLabel || s.positionId.slice(0, 8)}
              </span>
              {s.isActive ? <span className="admin-tag">active</span> : null}
            </div>
            <div className="admin-history-item-meta">
              <span>Chain {s.chainId}</span>
              <span className="admin-mono">NFT {s.nftTokenId}</span>
            </div>
            <div className="admin-history-item-meta">
              <span>{formatDate(s.startedAt)}</span>
              <span>→</span>
              <span>{s.endedAt ? formatDate(s.endedAt) : "active"}</span>
            </div>
            <div className="admin-history-item-meta">
              <span>{s.closeReason ?? "—"}</span>
              <span>{s.feeApr !== null ? `${s.feeApr.toFixed(2)}% APR` : "—"}</span>
            </div>
          </article>
        );
      })}
    </div>
  );
}

function FinanceHistory({ entries, loading, error }: {
  entries: LedgerEntry[];
  loading: boolean;
  error: string | null;
}) {
  if (loading) return <p className="admin-muted">Loading ledger…</p>;
  if (error) return <p className="admin-error">{error}</p>;
  if (entries.length === 0) return <p className="admin-muted">No ledger entries</p>;

  return (
    <div className="admin-history-list">
      {entries.map((entry) => {
        const amountNum = Number(entry.amount);
        const isCredit = Number.isFinite(amountNum) && amountNum >= 0;
        const hint = ledgerReferenceHint(entry.reference);
        return (
          <article key={entry.id} className="admin-history-item">
            <div className="admin-history-item-header">
              <span className="admin-history-item-title">{ledgerTypeLabel(entry.type)}</span>
              <span className={isCredit ? "admin-amount--credit" : "admin-amount--debit"}>
                {isCredit ? "+" : ""}
                {entry.amount}
              </span>
            </div>
            <div className="admin-history-item-meta">
              <span>{formatDate(entry.createdAt)}</span>
            </div>
            {hint ? (
              <div className="admin-history-item-hint admin-mono">{hint}</div>
            ) : null}
          </article>
        );
      })}
    </div>
  );
}

export function AdminUserDetail({
  userId,
  fallbackUser,
  onBack,
  onAdjustBalance,
}: {
  userId: string;
  fallbackUser?: AdminUserRow;
  onBack: () => void;
  onAdjustBalance: () => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<HistoryTab>("positions");

  const userQ = useQuery({
    queryKey: ["admin-user", userId],
    queryFn: async () => {
      const res = await apiFetch(`/admin/users/${encodeURIComponent(userId)}`);
      if (!res.ok) throw new Error(await readApiErrorBody(res));
      return res.json() as Promise<AdminUserRow>;
    },
    initialData: fallbackUser,
  });

  const chainQ = useQuery({
    queryKey: ["admin-user-chain", userId],
    queryFn: async () => {
      const res = await apiFetch(`/admin/users/${encodeURIComponent(userId)}/chain-history`);
      if (!res.ok) throw new Error(await readApiErrorBody(res));
      const data = (await res.json()) as { segments: ChainHistorySegment[] };
      return Array.isArray(data.segments) ? data.segments : [];
    },
  });

  const ledgerQ = useQuery({
    queryKey: ["admin-user-ledger", userId],
    queryFn: async () => {
      const res = await apiFetch(`/admin/users/${encodeURIComponent(userId)}/ledger`);
      if (!res.ok) throw new Error(await readApiErrorBody(res));
      const data = (await res.json()) as { entries: LedgerEntry[] };
      return Array.isArray(data.entries) ? data.entries : [];
    },
  });

  const banMut = useMutation({
    mutationFn: async (banned: boolean) => {
      const res = await apiFetch(`/admin/users/${encodeURIComponent(userId)}/ban`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ banned }),
      });
      if (!res.ok) throw new Error(await readApiErrorBody(res));
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin-users"] });
      void qc.invalidateQueries({ queryKey: ["admin-user", userId] });
    },
  });

  const user = userQ.data;
  if (userQ.isLoading && !user) {
    return (
      <div className="admin-dashboard">
        <p className="admin-muted">Loading user…</p>
      </div>
    );
  }

  if (userQ.isError && !user) {
    return (
      <div className="admin-dashboard">
        <button type="button" className="admin-back-btn" onClick={onBack}>
          ← Back
        </button>
        <p className="admin-error">{userQ.error instanceof Error ? userQ.error.message : "Error"}</p>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="admin-dashboard">
        <button type="button" className="admin-back-btn" onClick={onBack}>
          ← Back
        </button>
        <p className="admin-error">User not found</p>
      </div>
    );
  }

  return (
    <div className="admin-dashboard">
      <button type="button" className="admin-back-btn" onClick={onBack}>
        ← Back
      </button>

      <AdminUserCardTitle user={user} />

      <AdminUserCard
        user={user}
        showTitle={false}
        banPending={banMut.isPending}
        onBanToggle={() => void banMut.mutate(!user.bannedAt)}
        onAdjustBalance={onAdjustBalance}
      />

      <div className="admin-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "positions"}
          className={`admin-tab${tab === "positions" ? " admin-tab--active" : ""}`}
          onClick={() => setTab("positions")}
        >
          Positions
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "finance"}
          className={`admin-tab${tab === "finance" ? " admin-tab--active" : ""}`}
          onClick={() => setTab("finance")}
        >
          Finance
        </button>
      </div>

      {tab === "positions" ? (
        <PositionsHistory
          segments={chainQ.data ?? []}
          loading={chainQ.isLoading}
          error={chainQ.isError ? (chainQ.error instanceof Error ? chainQ.error.message : "Error") : null}
        />
      ) : (
        <FinanceHistory
          entries={ledgerQ.data ?? []}
          loading={ledgerQ.isLoading}
          error={ledgerQ.isError ? (ledgerQ.error instanceof Error ? ledgerQ.error.message : "Error") : null}
        />
      )}
    </div>
  );
}
