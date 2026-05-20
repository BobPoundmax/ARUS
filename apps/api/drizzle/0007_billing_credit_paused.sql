ALTER TABLE "profiles" ADD COLUMN IF NOT EXISTS "billing_credit_paused" boolean DEFAULT false NOT NULL;
