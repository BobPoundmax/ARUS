import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { accountLedgerEntries, depositIntents } from "../db/schema.js";
import type { Env } from "../lib/env.js";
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

export function registerBillingRoutes(
  app: FastifyInstance,
  opts: {
    db: Db;
    env: Env;
    requireUser: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  },
): void {
  const { db, env, requireUser } = opts;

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
        // #region agent log
        fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "2d8b1d" },
          body: JSON.stringify({
            sessionId: "2d8b1d",
            runId: "pre-fix",
            hypothesisId: "H4",
            location: "registerBillingRoutes.ts:GET_min-top-up-usd",
            message: "resolved min top-up",
            data: { payCurrency, minTopUpUsd },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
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

      if (npStatus === "finished") {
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

    return { ok: true };
  });
}
