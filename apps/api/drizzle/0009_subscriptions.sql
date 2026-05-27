ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "subscription_tier" text NOT NULL DEFAULT 'free';
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "subscription_expires_at" timestamptz;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "subscription_auto_renew" boolean NOT NULL DEFAULT false;
ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "subscription_last_paid_usd" numeric(18, 8);
