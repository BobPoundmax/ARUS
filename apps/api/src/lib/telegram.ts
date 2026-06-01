import crypto from "node:crypto";

export type ValidateTelegramInitDataOptions = {
  /**
   * Reject initData whose `auth_date` is older than this many seconds. Prevents replay of a
   * captured initData string (the HMAC alone never expires). `0`/undefined disables the check.
   */
  maxAgeSeconds?: number;
  /** Override "now" (unix seconds) for tests. */
  nowSeconds?: number;
};

/** Validates Telegram Web App initData per https://core.telegram.org/bots/webapp#validating-data-received-via-the-mini-app */
export function validateTelegramInitData(
  initData: string,
  botToken: string,
  opts?: ValidateTelegramInitDataOptions,
): boolean {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return false;
  const entries = [...params.entries()].filter(([k]) => k !== "hash");
  entries.sort(([a], [b]) => a.localeCompare(b));
  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const computed = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  if (computed !== hash) return false;

  const maxAge = opts?.maxAgeSeconds;
  if (maxAge && maxAge > 0) {
    const authDateRaw = params.get("auth_date");
    const authDate = authDateRaw ? Number(authDateRaw) : NaN;
    if (!Number.isFinite(authDate) || authDate <= 0) return false;
    const now = opts?.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (now - authDate > maxAge) return false;
  }
  return true;
}

export type TelegramInitDataUser = { id: number; first_name?: string; username?: string };

/** Stored without @, lowercase; empty/missing → null. */
export function normalizeTelegramUsername(username?: string): string | null {
  const u = username?.trim();
  if (!u) return null;
  const bare = u.startsWith("@") ? u.slice(1) : u;
  const normalized = bare.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function parseInitDataUser(initData: string): TelegramInitDataUser | null {
  const params = new URLSearchParams(initData);
  const user = params.get("user");
  if (!user) return null;
  try {
    return JSON.parse(user) as { id: number; first_name?: string; username?: string };
  } catch {
    return null;
  }
}
