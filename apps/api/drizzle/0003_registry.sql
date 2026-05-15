CREATE TABLE "networks" (
	"chain_id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"native_symbol" text NOT NULL,
	"sort_order" integer NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"factory" text,
	"nonfungible_position_manager" text,
	"swap_router02" text,
	"quoter_v2" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain_id" integer NOT NULL,
	"symbol" text NOT NULL,
	"address" text NOT NULL,
	"decimals" integer NOT NULL,
	"sort_order" integer NOT NULL,
	"tier" text DEFAULT 'core' NOT NULL,
	"ui_label" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pairs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain_id" integer NOT NULL,
	"token0_id" uuid NOT NULL,
	"token1_id" uuid NOT NULL,
	"ui_label" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pools" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pair_id" uuid NOT NULL,
	"fee" integer NOT NULL,
	"pool_address" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tokens" ADD CONSTRAINT "tokens_chain_id_networks_chain_id_fk" FOREIGN KEY ("chain_id") REFERENCES "public"."networks"("chain_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pairs" ADD CONSTRAINT "pairs_chain_id_networks_chain_id_fk" FOREIGN KEY ("chain_id") REFERENCES "public"."networks"("chain_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pairs" ADD CONSTRAINT "pairs_token0_id_tokens_id_fk" FOREIGN KEY ("token0_id") REFERENCES "public"."tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pairs" ADD CONSTRAINT "pairs_token1_id_tokens_id_fk" FOREIGN KEY ("token1_id") REFERENCES "public"."tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pools" ADD CONSTRAINT "pools_pair_id_pairs_id_fk" FOREIGN KEY ("pair_id") REFERENCES "public"."pairs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tokens_chain_symbol_uidx" ON "tokens" USING btree ("chain_id","symbol");--> statement-breakpoint
CREATE UNIQUE INDEX "tokens_chain_address_uidx" ON "tokens" USING btree ("chain_id","address");--> statement-breakpoint
CREATE UNIQUE INDEX "pairs_chain_tokens_uidx" ON "pairs" USING btree ("chain_id","token0_id","token1_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pools_pair_fee_uidx" ON "pools" USING btree ("pair_id","fee");
