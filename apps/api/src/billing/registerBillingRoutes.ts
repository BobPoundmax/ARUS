import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { and, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { accountLedgerEntries, depositIntents, users } from "../db/schema.js";
import { notifyAdminsDeposit } from "../lib/adminTelegramNotify.js";
import type { Env } from "../lib/env.js";
import { refreshBillingCreditPaused } from "./creditPause.js";
import {
  InsufficientCreditForSubscriptionError,
  clearSubscriptionSchedule,
  purchaseSubscription,
  scheduleSubscriptionDowngrade,
  setSubscriptionAutoRenew,
  subscriptionApiPayload,
  SubscriptionNotActiveError,
  SubscriptionScheduleNotAllowedError,
  SubscriptionUpgradeNotAllowedError,
  getUserSubscriptionState,
} from "./subscription.js";
import { countEnabledAutoRebalancePositions } from "./subscriptionSlots.js";
import { isBillingConfigured } from "./billingEnv.js";
import { getBillingCurrencyOptions, invalidateBillingCurrencyOptionsCache } from "./currencyOptions.js";
import { resolveEffectiveMinTopUpUsdForPayCurrency } from "./effectiveMinTopUpUsd.js";
import { nowpaymentsCreatePayment } from "./nowpaymentsClient.js";
import {
  npPaymentIdFromBody,
  npPaymentStatusFromBody,
  verifyNowpaymentsIpnSignature,
} from "./nowpaymentsIpn.js";

function toUsdCreditDecimalString(amount: number): string {
  if (!Number.isFinite(amount)) return "0";
  return amount.toFixed(8).replace(/\.?0+$/, "") || "0";
}

const depositBodySchema = z.object({
  priceAmountUsd: z.number().finite().positive(),
  payCurrency: z.string().trim().min(2).max(64),
});

const ledgerQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export function registerBillingRoutes(
  app: FastifyInstance,
  opts: {
    db: Db;
    env: Env;
    requireUser: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  },
): void {
  const { db, env, requireUser } = opts;

  async function subscriptionResponse(userId: string, effective: Awaited<ReturnType<typeof getUserSubscriptionState>>) {
    const slotsUsed = await countEnabledAutoRebalancePositions(db, userId);
    return subscriptionApiPayload(effective, { slotsUsed });
  }

  app.get("/billing/subscription", { preHandler: requireUser }, async (req) => {
    const effective = await getUserSubscriptionState(db, req.userId!);
    return subscriptionResponse(req.userId!, effective);
  });

  app.post("/billing/subscription/purchase", { preHandler: requireUser }, async (req, reply) => {
    const parsed = z
      .object({ tier: z.enum(["club", "unlimited"]) })
      .safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid_body" });
    try {
      const effective = await purchaseSubscription(db, req.userId!, parsed.data.tier);
      await refreshBillingCreditPaused(db, req.userId!);
      return subscriptionResponse(req.userId!, effective);
    } catch (e) {
      if (e instanceof InsufficientCreditForSubscriptionError) {
        return reply.status(402).send({ error: e.code });
      }
      if (e instanceof SubscriptionUpgradeNotAllowedError) {
        return reply.status(400).send({ error: e.code });
      }
      throw e;
    }
  });

  app.patch("/billing/subscription", { preHandler: requireUser }, async (req, reply) => {
    const parsed = z.object({ autoRenew: z.boolean() }).safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid_body" });
    const effective = await setSubscriptionAutoRenew(db, req.userId!, parsed.data.autoRenew);
    return subscriptionResponse(req.userId!, effective);
  });

  app.post("/billing/subscription/schedule", { preHandler: requireUser }, async (req, reply) => {
    const parsed = z
      .object({ tier: z.enum(["club", "free"]) })
      .safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid_body" });
    try {
      const effective = await scheduleSubscriptionDowngrade(db, req.userId!, parsed.data.tier);
      return subscriptionResponse(req.userId!, effective);
    } catch (e) {
      if (e instanceof SubscriptionNotActiveError) {
        return reply.status(400).send({ error: e.code });
      }
      if (e instanceof SubscriptionScheduleNotAllowedError) {
        return reply.status(400).send({ error: e.code });
      }
      throw e;
    }
  });

  app.delete("/billing/subscription/schedule", { preHandler: requireUser }, async (req, reply) => {
    try {
      const effective = await clearSubscriptionSchedule(db, req.userId!);
      return subscriptionResponse(req.userId!, effective);
    } catch (e) {
      if (e instanceof SubscriptionNotActiveError) {
        return reply.status(400).send({ error: e.code });
      }
      throw e;
    }
  });

  app.get("/billing/ledger", { preHandler: requireUser }, async (req, reply) => {
    const parsed = ledgerQuerySchema.safeParse(req.query);
    if (!parsed.success) return reply.status(400).send({ error: "invalid_query" });
    const limit = parsed.data.limit ?? 20;

    const rows = await db
      .select({
        id: accountLedgerEntries.id,
        amount: accountLedgerEntries.amount,
        type: accountLedgerEntries.type,
        reference: accountLedgerEntries.reference,
        createdAt: accountLedgerEntries.createdAt,
      })
      .from(accountLedgerEntries)
      .where(eq(accountLedgerEntries.userId, req.userId!))
      .orderBy(desc(accountLedgerEntries.createdAt))
      .limit(limit);

    return {
      entries: rows.map((row) => ({
        id: row.id,
        amount: String(row.amount),
        type: row.type,
        reference: row.reference ?? {},
        createdAt: row.createdAt.toISOString(),
      })),
    };
  });

  app.get(
    "/billing/nowpayments/currency-options",
    { preHandler: requireUser },
    async (req, reply) => {
      if (!env.NOWPAYMENTS_API_KEY) {
        return reply.status(503).send({ error: "billing_not_configured" });
      }
      const q = req.query as { refresh?: string };
      const refresh = q.refresh === "1" || q.refresh === "true";
      if (refresh) invalidateBillingCurrencyOptionsCache();
      try {
        const { payload } = await getBillingCurrencyOptions(env, refresh);
        return payload;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        app.log.warn({ err: msg }, "nowpayments_currency_options_failed");
        return reply.status(502).send({ error: "currency_options_failed", detail: msg.slice(0, 400) });
      }
    },
  );

  app.get(
    "/billing/nowpayments/min-top-up-usd",
    { preHandler: requireUser },
    async (req, reply) => {
      if (!env.NOWPAYMENTS_API_KEY) {
        return reply.status(503).send({ error: "billing_not_configured" });
      }
      const q = req.query as { pay_currency?: string };
      const payCurrency = typeof q.pay_currency === "string" ? q.pay_currency.trim().toLowerCase() : "";
      if (!payCurrency) {
        return reply.status(400).send({ error: "missing_pay_currency" });
      }
      try {
        const { validCodes } = await getBillingCurrencyOptions(env, false);
        if (validCodes.size === 0) {
          return reply.status(503).send({ error: "no_pay_currencies_available" });
        }
        if (!validCodes.has(payCurrency)) {
          return reply.status(400).send({ error: "invalid_pay_currency" });
        }
        const minTopUpUsd = await resolveEffectiveMinTopUpUsdForPayCurrency(env, payCurrency);
        return { minTopUpUsd };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        app.log.warn({ err: msg }, "nowpayments_min_top_up_usd_failed");
        return reply.status(502).send({ error: "min_top_up_usd_failed", detail: msg.slice(0, 400) });
      }
    },
  );

  app.post(
    "/billing/deposit-intents",
    { preHandler: requireUser },
    async (req, reply) => {
      if (!isBillingConfigured(env)) {
        return reply.status(503).send({ error: "billing_not_configured" });
      }
      const parsed = depositBodySchema.safeParse(req.body);
      if (!parsed.success) return reply.status(400).send({ error: "invalid_body" });

      const max = env.NOWPAYMENTS_MAX_TOPUP_USD;
      const amt = parsed.data.priceAmountUsd;

      const expectedStr = toUsdCreditDecimalString(amt);
      const payCurrency = parsed.data.payCurrency.trim().toLowerCase();

      const { validCodes } = await getBillingCurrencyOptions(env, false);
      if (validCodes.size === 0) {
        return reply.status(503).send({ error: "no_pay_currencies_available" });
      }
      if (!validCodes.has(payCurrency)) {
        return reply.status(400).send({ error: "invalid_pay_currency" });
      }

      let effectiveMin: number;
      try {
        effectiveMin = await resolveEffectiveMinTopUpUsdForPayCurrency(env, payCurrency);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        app.log.warn({ err: msg }, "nowpayments_effective_min_failed");
        return reply.status(502).send({ error: "min_top_up_usd_failed", detail: msg.slice(0, 400) });
      }
      if (amt < effectiveMin || amt > max) {
        return reply.status(400).send({ error: "amount_out_of_range", min: effectiveMin, max });
      }

      const orderId = randomUUID();
      const ipnUrl = `${env.API_PUBLIC_URL}/billing/nowpayments/ipn`;

      let np: Record<string, unknown>;
      try {
        np = await nowpaymentsCreatePayment(env, {
          priceAmount: amt,
          priceCurrency: "usd",
          payCurrency,
          orderId,
          ipnCallbackUrl: ipnUrl,
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        app.log.warn({ err: msg }, "nowpayments_create_failed");
        return reply.status(502).send({ error: "nowpayments_create_failed", detail: msg.slice(0, 400) });
      }

      const paymentId = np.payment_id !== undefined && np.payment_id !== null ? String(np.payment_id) : "";
      if (!paymentId) {
        return reply.status(502).send({ error: "nowpayments_missing_payment_id" });
      }

      const payAddress = typeof np.pay_address === "string" ? np.pay_address : "";
      const payAmount = np.pay_amount !== undefined && np.pay_amount !== null ? String(np.pay_amount) : "";
      const invoiceUrl = typeof np.invoice_url === "string" ? np.invoice_url : null;
      const npStatus = typeof np.payment_status === "string" ? np.payment_status : null;

      const now = new Date();
      await db.insert(depositIntents).values({
        userId: req.userId!,
        nowpaymentsPaymentId: paymentId,
        orderId,
        expectedUsdCredit: expectedStr,
        priceCurrency: "usd",
        payCurrency,
        status: "awaiting_payment",
        lastNpPaymentStatus: npStatus,
        payAddress: payAddress || null,
        payAmount: payAmount || null,
        invoiceUrl,
        npCreateResponse: np,
        createdAt: now,
        updatedAt: now,
      });

      return {
        orderId,
        paymentId,
        expectedUsdCredit: expectedStr,
        payCurrency,
        payAddress,
        payAmount,
        invoiceUrl,
        paymentStatus: npStatus,
      };
    },
  );

  app.get(
    "/billing/deposit-intents/:orderId",
    { preHandler: requireUser },
    async (req, reply) => {
      const orderId = (req.params as { orderId?: string }).orderId;
      if (!orderId || !/^[0-9a-f-]{36}$/i.test(orderId)) {
        return reply.status(400).send({ error: "invalid_order_id" });
      }
      const [row] = await db
        .select()
        .from(depositIntents)
        .where(and(eq(depositIntents.orderId, orderId), eq(depositIntents.userId, req.userId!)))
        .limit(1);
      if (!row) return reply.status(404).send({ error: "not_found" });
      return {
        orderId: row.orderId,
        status: row.status,
        expectedUsdCredit: String(row.expectedUsdCredit),
        payCurrency: row.payCurrency,
        payAddress: row.payAddress,
        payAmount: row.payAmount,
        invoiceUrl: row.invoiceUrl,
        lastNpPaymentStatus: row.lastNpPaymentStatus,
        updatedAt: row.updatedAt?.toISOString() ?? null,
      };
    },
  );

  app.post("/billing/nowpayments/ipn", async (req, reply) => {
    const secret = env.NOWPAYMENTS_IPN_SECRET;
    if (!secret) {
      return reply.status(503).send({ error: "billing_not_configured" });
    }

    const sig = req.headers["x-nowpayments-sig"];
    if (!verifyNowpaymentsIpnSignature(req.body, sig, secret)) {
      return reply.status(403).send({ error: "invalid_ipn_signature" });
    }

    const paymentId = npPaymentIdFromBody(req.body);
    if (!paymentId) {
      return reply.status(400).send({ error: "missing_payment_id" });
    }

    const npStatus = npPaymentStatusFromBody(req.body) ?? "";

    let creditedUserId: string | null = null;
    let creditedAmountUsd: string | null = null;

    await db.transaction(async (tx) => {
      const [intent] = await tx
        .select()
        .from(depositIntents)
        .where(eq(depositIntents.nowpaymentsPaymentId, paymentId))
        .limit(1);

      if (!intent) {
        app.log.warn({ paymentId }, "nowpayments_ipn_unknown_payment");
        return;
      }

      const now = new Date();
      const alreadyCredited = intent.status === "credited";

      if (npStatus === "finished") {
        if (!alreadyCredited) {
          creditedUserId = intent.userId;
          creditedAmountUsd = String(intent.expectedUsdCredit);
        }
        const creditStr = String(intent.expectedUsdCredit);
        await tx
          .insert(accountLedgerEntries)
          .values({
            userId: intent.userId,
            amount: creditStr,
            currency: "USD_CREDIT",
            type: "crypto_deposit",
            reference: { nowpayments_payment_id: paymentId, order_id: intent.orderId },
            idempotencyKey: `np_ipn:${paymentId}:finished_credit`,
          })
          .onConflictDoNothing({ target: accountLedgerEntries.idempotencyKey });

        await tx
          .update(depositIntents)
          .set({
            status: "credited",
            lastNpPaymentStatus: npStatus,
            updatedAt: now,
          })
          .where(eq(depositIntents.id, intent.id));
        return;
      }

      if (npStatus === "failed" || npStatus === "refunded") {
        await tx
          .update(depositIntents)
          .set({
            status: "failed",
            lastNpPaymentStatus: npStatus,
            updatedAt: now,
          })
          .where(and(eq(depositIntents.id, intent.id), ne(depositIntents.status, "credited")));
        return;
      }

      if (npStatus === "expired") {
        await tx
          .update(depositIntents)
          .set({
            status: "expired",
            lastNpPaymentStatus: npStatus,
            updatedAt: now,
          })
          .where(and(eq(depositIntents.id, intent.id), ne(depositIntents.status, "credited")));
        return;
      }

      await tx
        .update(depositIntents)
        .set({
          lastNpPaymentStatus: npStatus || null,
          updatedAt: now,
        })
        .where(eq(depositIntents.id, intent.id));
    });

    if (creditedUserId) {
      await refreshBillingCreditPaused(db, creditedUserId);
      if (creditedAmountUsd) {
        void db
          .select({
            telegramId: users.telegramId,
            telegramUsername: users.telegramUsername,
          })
          .from(users)
          .where(eq(users.id, creditedUserId))
          .limit(1)
          .then(([u]) => {
            if (!u) return;
            return notifyAdminsDeposit(env, db, {
              userId: creditedUserId!,
              telegramId: Number(u.telegramId),
              telegramUsername: u.telegramUsername,
              amountUsd: creditedAmountUsd!,
            });
          })
          .catch((e) =>
            app.log.warn({ err: e, userId: creditedUserId }, "admin_notify_deposit_failed"),
          );
      }
    }

    return { ok: true };
  });
}
