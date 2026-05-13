CREATE TABLE "account_ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"amount" numeric(18, 8) NOT NULL,
	"currency" text DEFAULT 'USD_CREDIT' NOT NULL,
	"type" text NOT NULL,
	"reference" jsonb DEFAULT '{}' NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_ledger_entries_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
ALTER TABLE "account_ledger_entries" ADD CONSTRAINT "account_ledger_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE TABLE "deposit_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"nowpayments_payment_id" text,
	"order_id" text NOT NULL,
	"expected_usd_credit" numeric(18, 8) NOT NULL,
	"price_currency" text DEFAULT 'usd' NOT NULL,
	"pay_currency" text NOT NULL,
	"status" text DEFAULT 'awaiting_payment' NOT NULL,
	"last_np_payment_status" text,
	"pay_address" text,
	"pay_amount" text,
	"invoice_url" text,
	"np_create_response" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deposit_intents_order_id_unique" UNIQUE("order_id")
);
--> statement-breakpoint
ALTER TABLE "deposit_intents" ADD CONSTRAINT "deposit_intents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "deposit_intents_np_payment_uidx" ON "deposit_intents" USING btree ("nowpayments_payment_id");--> statement-breakpoint
CREATE INDEX "deposit_intents_user_id_idx" ON "deposit_intents" USING btree ("user_id");
