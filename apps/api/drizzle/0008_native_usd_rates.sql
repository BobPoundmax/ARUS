CREATE TABLE IF NOT EXISTS "native_usd_rates" (
  "chain_id" integer PRIMARY KEY NOT NULL,
  "native_symbol" text NOT NULL,
  "usd_per_native" numeric(24, 12) NOT NULL,
  "source" text NOT NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
