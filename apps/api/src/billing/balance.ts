import { eq, sum } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { accountLedgerEntries } from "../db/schema.js";

export async function getUsdCreditBalance(db: Db, userId: string): Promise<string> {
  const [row] = await db
    .select({ total: sum(accountLedgerEntries.amount) })
    .from(accountLedgerEntries)
    .where(eq(accountLedgerEntries.userId, userId));
  const t = row?.total;
  if (t === null || t === undefined) return "0";
  return String(t);
}
