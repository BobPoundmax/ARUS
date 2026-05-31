import {
  bigint,
  boolean,
  integer,
  jsonb,
  numeric,
  pgTable,
  uniqueIndex,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  telegramId: bigint("telegram_id", { mode: "number" }).notNull().unique(),
  telegramUsername: text("telegram_username"),
  bannedAt: timestamp("banned_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const profiles = pgTable("profiles", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  uiDefaultChainId: integer("ui_default_chain_id").notNull().default(8453),
  locale: text("locale").notNull().default("en"),
  utilizationPercent: integer("utilization_percent").notNull().default(50),
  telegramChatId: bigint("telegram_chat_id", { mode: "number" }),
  /** Chat id for admin bot notifications (separate from main bot). */
  adminTelegramChatId: bigint("admin_telegram_chat_id", { mode: "number" }),
  billingCreditPaused: boolean("billing_credit_paused").notNull().default(false),
  subscriptionTier: text("subscription_tier").notNull().default("free"),
  subscriptionExpiresAt: timestamp("subscription_expires_at", { withTimezone: true }),
  subscriptionAutoRenew: boolean("subscription_auto_renew").notNull().default(false),
  subscriptionLastPaidUsd: numeric("subscription_last_paid_usd", { precision: 18, scale: 8 }),
  subscriptionRenewalTier: text("subscription_renewal_tier"),
});

/** mode: `wc` | `pk` */
export const wallets = pgTable("wallets", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  mode: text("mode").notNull(),
  executorAddress: text("executor_address").notNull(),
  encPayload: text("enc_payload"),
  wcSessionRef: text("wc_session_ref"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

export const walletNativeBalances = pgTable(
  "wallet_native_balances",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id, { onDelete: "cascade" }),
    chainId: integer("chain_id").notNull(),
    nativeWei: text("native_wei").notNull().default("0"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    walletChainUnique: uniqueIndex("wallet_native_balances_wallet_chain_uidx").on(
      table.walletId,
      table.chainId,
    ),
  }),
);

export const positions = pgTable("positions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  chainId: integer("chain_id").notNull(),
  nftTokenId: text("nft_token_id").notNull(),
  poolAddress: text("pool_address"),
  label: text("label"),
  automation: jsonb("automation").$type<Record<string, unknown>>(),
  status: text("status").notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** WC auto-rebalance on-chain delegation (active row per position). */
export const positionDelegations = pgTable("position_delegations", {
  id: uuid("id").primaryKey().defaultRandom(),
  positionId: uuid("position_id")
    .notNull()
    .references(() => positions.id, { onDelete: "cascade" }),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  chainId: integer("chain_id").notNull(),
  delegateAddress: text("delegate_address").notNull(),
  onChainDelegationId: text("on_chain_delegation_id").notNull(),
  nftTokenId: text("nft_token_id").notNull(),
  token0: text("token0").notNull(),
  token1: text("token1").notNull(),
  fee: integer("fee").notNull(),
  maxSpend0: text("max_spend0").notNull(),
  maxSpend1: text("max_spend1").notNull(),
  spent0: text("spent0").notNull().default("0"),
  spent1: text("spent1").notNull().default("0"),
  status: text("status").notNull().default("active"),
  grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

/** status: pending | running | completed | failed | dead */
export const jobs = pgTable("jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  type: text("type").notNull(),
  positionId: uuid("position_id").references(() => positions.id, { onDelete: "set null" }),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("pending"),
  runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(5),
  lastError: text("last_error"),
  payload: jsonb("payload").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const idempotencyKeys = pgTable("idempotency_keys", {
  key: text("key").primaryKey(),
  userId: uuid("user_id").notNull(),
  response: jsonb("response").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Append-only ledger: positive = credit, negative = debit. Amount in USD_CREDIT units. */
export const accountLedgerEntries = pgTable("account_ledger_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  amount: numeric("amount", { precision: 18, scale: 8 }).notNull(),
  currency: text("currency").notNull().default("USD_CREDIT"),
  type: text("type").notNull(),
  reference: jsonb("reference").$type<Record<string, unknown>>().notNull().default({}),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Native token USD price per chain (refreshed at worker tick). */
export const nativeUsdRates = pgTable("native_usd_rates", {
  chainId: integer("chain_id").primaryKey(),
  nativeSymbol: text("native_symbol").notNull(),
  usdPerNative: numeric("usd_per_native", { precision: 24, scale: 12 }).notNull(),
  source: text("source").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** NOWPayments invoice / local intent before IPN credits the ledger. */
export const depositIntents = pgTable(
  "deposit_intents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    nowpaymentsPaymentId: text("nowpayments_payment_id"),
    orderId: text("order_id").notNull().unique(),
    expectedUsdCredit: numeric("expected_usd_credit", { precision: 18, scale: 8 }).notNull(),
    priceCurrency: text("price_currency").notNull().default("usd"),
    payCurrency: text("pay_currency").notNull(),
    status: text("status").notNull().default("awaiting_payment"),
    lastNpPaymentStatus: text("last_np_payment_status"),
    payAddress: text("pay_address"),
    payAmount: text("pay_amount"),
    invoiceUrl: text("invoice_url"),
    npCreateResponse: jsonb("np_create_response").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    npPaymentIdUidx: uniqueIndex("deposit_intents_np_payment_uidx").on(table.nowpaymentsPaymentId),
  }),
);

/** EVM network + Uniswap v3 deployment metadata. */
export const networks = pgTable("networks", {
  chainId: integer("chain_id").primaryKey(),
  name: text("name").notNull(),
  nativeSymbol: text("native_symbol").notNull(),
  sortOrder: integer("sort_order").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  factory: text("factory"),
  nonfungiblePositionManager: text("nonfungible_position_manager"),
  swapRouter02: text("swap_router02"),
  quoterV2: text("quoter_v2"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** tier: `core` | `extended` */
export const tokens = pgTable(
  "tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chainId: integer("chain_id")
      .notNull()
      .references(() => networks.chainId, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    address: text("address").notNull(),
    decimals: integer("decimals").notNull(),
    sortOrder: integer("sort_order").notNull(),
    tier: text("tier").notNull().default("core"),
    uiLabel: text("ui_label"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    chainSymbolUidx: uniqueIndex("tokens_chain_symbol_uidx").on(table.chainId, table.symbol),
    chainAddressUidx: uniqueIndex("tokens_chain_address_uidx").on(table.chainId, table.address),
  }),
);

export const pairs = pgTable(
  "pairs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chainId: integer("chain_id")
      .notNull()
      .references(() => networks.chainId, { onDelete: "cascade" }),
    token0Id: uuid("token0_id")
      .notNull()
      .references(() => tokens.id, { onDelete: "cascade" }),
    token1Id: uuid("token1_id")
      .notNull()
      .references(() => tokens.id, { onDelete: "cascade" }),
    uiLabel: text("ui_label").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    chainTokensUidx: uniqueIndex("pairs_chain_tokens_uidx").on(
      table.chainId,
      table.token0Id,
      table.token1Id,
    ),
  }),
);

export const pools = pgTable(
  "pools",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pairId: uuid("pair_id")
      .notNull()
      .references(() => pairs.id, { onDelete: "cascade" }),
    fee: integer("fee").notNull(),
    poolAddress: text("pool_address").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pairFeeUidx: uniqueIndex("pools_pair_fee_uidx").on(table.pairId, table.fee),
  }),
);
