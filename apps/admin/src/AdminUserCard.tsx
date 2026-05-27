import { useState } from "react";
import { copyToClipboard } from "./lib/copy";
import type { AdminUserRow } from "./types";

const ENC_PREVIEW_LEN = 24;

function formatDate(iso: string): string {
  const d = Date.parse(iso);
  if (Number.isNaN(d)) return iso;
  return new Date(d).toLocaleDateString();
}

function formatNativeEth(wei: string | null): string {
  if (!wei) return "—";
  try {
    const eth = Number(BigInt(wei)) / 1e18;
    if (!Number.isFinite(eth)) return "—";
    return eth.toLocaleString(undefined, { maximumFractionDigits: 6 });
  } catch {
    return "—";
  }
}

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

function UserTitle({ user, onOpen }: { user: AdminUserRow; onOpen?: () => void }) {
  const content = user.telegramUsername ? (
    <>
      @{user.telegramUsername}
      <span className="admin-user-card-subtitle"> · ID {user.telegramId}</span>
    </>
  ) : (
    <>TG {user.telegramId}</>
  );

  if (onOpen) {
    return (
      <button type="button" className="admin-user-link" onClick={onOpen}>
        {content}
      </button>
    );
  }

  return <h2 className="admin-user-card-title">{content}</h2>;
}

export function AdminUserCard({
  user,
  banPending,
  onBanToggle,
  onAdjustBalance,
  onOpen,
  showTitle = true,
}: {
  user: AdminUserRow;
  banPending: boolean;
  onBanToggle: () => void;
  onAdjustBalance: () => void;
  onOpen?: () => void;
  showTitle?: boolean;
}) {
  const executor = user.wallet?.executorAddress ?? null;
  const encPayload = user.wallet?.encPayload ?? null;

  return (
    <article className="admin-user-card">
      {showTitle ? (
        <header className="admin-user-card-header">
          <UserTitle user={user} onOpen={onOpen} />
          {user.bannedAt ? <span className="admin-tag">banned</span> : null}
        </header>
      ) : null}

      <div className="admin-user-fields">
        <div className="admin-kv-row">
          <span className="admin-kv-label">Registered</span>
          <span className="admin-kv-value">{formatDate(user.createdAt)}</span>
        </div>
        <div className="admin-kv-row">
          <span className="admin-kv-label">Credits</span>
          <span className="admin-kv-value">{user.usdCreditBalance}</span>
        </div>
        <div className="admin-kv-row">
          <span className="admin-kv-label">Native (ETH)</span>
          <span className="admin-kv-value">
            {formatNativeEth(user.walletNativeWei)}
            {user.walletNativeChainId ? (
              <span className="admin-user-card-subtitle"> · chain {user.walletNativeChainId}</span>
            ) : null}
          </span>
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

export function AdminUserCardTitle({ user }: { user: AdminUserRow }) {
  return (
    <header className="admin-detail-header">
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
  );
}
