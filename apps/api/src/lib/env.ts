import { z } from "zod";

/** Strips accidental `/billing/nowpayments/ipn` suffixes from misconfigured bases. Exported for tests. */
export function normalizeApiPublicUrl(raw: string): string {
  let s = raw.trim();
  const ipnSuffix = /\/billing\/nowpayments\/ipn$/;
  for (;;) {
    s = s.replace(/\/+$/, "");
    const before = s;
    s = s.replace(ipnSuffix, "");
    if (before === s) break;
  }
  return s;
}

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(3000),
  TELEGRAM_BOT_TOKEN: z.string().min(1),
  /** Max age (seconds) of Telegram initData `auth_date` before login is rejected (replay protection). `0` disables. */
  TELEGRAM_INITDATA_MAX_AGE_SEC: z.coerce.number().int().nonnegative().default(86_400),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(16),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  PK_ENCRYPTION_KEY: z.string().min(16),
  INTERNAL_WORKER_SECRET: z.string().min(16),
  /** Public API base URL (no trailing slash). Required for NOWPayments IPN callback when billing is enabled. */
  API_PUBLIC_URL: z.preprocess(
    (v) => (typeof v === "string" && v.trim().length > 0 ? normalizeApiPublicUrl(v) : undefined),
    z.string().min(1).optional(),
  ),
  NOWPAYMENTS_API_KEY: z.preprocess(
    (v) => (typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined),
    z.string().min(1).optional(),
  ),
  NOWPAYMENTS_IPN_SECRET: z.preprocess(
    (v) => (typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined),
    z.string().min(1).optional(),
  ),
  NOWPAYMENTS_API_BASE: z.preprocess(
    (v) => (typeof v === "string" && v.trim().length > 0 ? v.trim().replace(/\/$/, "") : undefined),
    z.string().min(1).optional(),
  ),
  NOWPAYMENTS_DEFAULT_PAY_CURRENCY: z.string().default("usdtbsc"),
  /** `pay_currency` slug of your NOWPayments payout / outcome wallet (status page "To"). Used with min-amount pay→outcome + estimate→usd. Defaults to NOWPAYMENTS_DEFAULT_PAY_CURRENCY when unset. */
  NOWPAYMENTS_OUTCOME_CURRENCY: z.preprocess(
    (v) => (typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined),
    z.string().min(2).optional(),
  ),
  NOWPAYMENTS_MIN_TOPUP_USD: z.coerce.number().positive().default(1),
  NOWPAYMENTS_MAX_TOPUP_USD: z.coerce.number().positive().default(50_000),
  /** Comma-separated `pay_currency` codes to show in top-up UI (e.g. `usdtbsc,usdttrc20`). Empty = all from NOWPayments. */
  NOWPAYMENTS_ALLOWED_PAY_CURRENCIES: z.preprocess(
    (v) => (typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined),
    z.string().min(1).optional(),
  ),
  RPC_URL_1: z.string().optional(),
  RPC_URL_8453: z.string().optional(),
  RPC_URL_42161: z.string().optional(),
  RPC_URL_56: z.string().optional(),
  RPC_URL_137: z.string().optional(),
  RPC_URL_143: z.string().optional(),
  RPC_URL_130: z.string().optional(),
  RPC_URL_10: z.string().optional(),
  RPC_URL_196: z.string().optional(),
  RPC_URL_100: z.string().optional(),
  WORKER_RETRY_BACKOFF_MS_BASE: z.coerce.number().default(5000),
  WORKER_RETRY_BACKOFF_CAP_MS: z.coerce.number().default(600_000),
  /** Optional max EIP-1559 fees (human-readable gwei). Exceeding max fee aborts send with retryable gas_fee_above_cap. */
  WORKER_MAX_FEE_PER_GAS_GWEI: z.string().optional(),
  WORKER_MAX_PRIORITY_FEE_PER_GAS_GWEI: z.string().optional(),
  /** Added per worker tx attempt (basis points), capped at 10 attempts in formula. */
  WORKER_GAS_BUMP_BPS_PER_ATTEMPT: z.coerce.number().default(1000),
  /** Optional: verify admin Mini App initData with a dedicated bot; defaults to `TELEGRAM_BOT_TOKEN` when unset. */
  ADMIN_TELEGRAM_BOT_TOKEN: z.preprocess(
    (v) => (typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined),
    z.string().min(1).optional(),
  ),
  /** Comma-separated Telegram usernames (no @), case-insensitive. */
  ADMIN_ALLOWED_TELEGRAM_USERNAMES: z.string().default(""),
  /** Comma-separated numeric Telegram user ids (stable allowlist). */
  ADMIN_ALLOWED_TELEGRAM_IDS: z.string().default(""),
  /** Hot wallet that pays gas and calls ArusRebalanceDelegate (WC auto-rebalance). */
  REBALANCE_RELAYER_PRIVATE_KEY: z.preprocess(
    (v) => (typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined),
    z.string().min(1).optional(),
  ),
  REBALANCE_DELEGATE_ADDRESS_8453: z.preprocess(
    (v) => (typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined),
    z.string().min(1).optional(),
  ),
  /** Comma-separated chain IDs where WC auto-rebalance is allowed (empty = blocked on all chains). */
  WC_AUTO_REBALANCE_CHAIN_IDS: z.string().default(""),
});

export type Env = z.infer<typeof schema>;

export function getAdminTelegramBotToken(env: Env): string {
  return env.ADMIN_TELEGRAM_BOT_TOKEN ?? env.TELEGRAM_BOT_TOKEN;
}

let cached: Env | null = null;

export function loadEnv(): Env {
  if (cached) return cached;
  cached = schema.parse(process.env);
  return cached;
}
