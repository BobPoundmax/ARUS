import type { SupportedChainId } from "@arus/contracts";
import { getChainRegistryRecord, getSupportedChainIds } from "../services/registry.js";

export type BillingCoinOption = { code: string; label: string };
export type BillingNetworkOption = { id: string; chainId: number; label: string; coins: BillingCoinOption[] };
export type BillingCurrencyOptionsPayload = {
  networks: BillingNetworkOption[];
  defaultNetworkId: string | null;
  defaultPayCurrency: string | null;
  minTopUpUsd: number;
  maxTopUpUsd: number;
};

export type FlatCurrencyRow = { code: string; name: string; network: string };
export type TaggedBillingRow = { row: FlatCurrencyRow; chainId: SupportedChainId };

export function parsePayCurrencyAllowlist(raw: string | undefined): Set<string> | null {
  if (!raw?.trim()) return null;
  const set = new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0),
  );
  return set.size > 0 ? set : null;
}

/** Guess network label from NOWPayments `pay_currency` code when only flat list is available. */
export function guessNetworkFromPayCode(code: string): string {
  const c = code.toLowerCase();
  if (c.includes("trc20") || c.endsWith("trx") || c.includes("trc")) return "TRON";
  if (c.includes("bsc") || c.includes("bep20") || c.includes("bnbbsc")) return "BSC";
  if (c.includes("erc20") || c === "eth" || c.startsWith("op") || c.includes("arb")) return "Ethereum / L2";
  if (c.startsWith("btc") || c === "btc") return "Bitcoin";
  if (c.includes("sol") || c.includes("spl")) return "Solana";
  if (c.includes("ton")) return "TON";
  return "Other";
}

export function rowsFromPlainCodes(codes: string[]): FlatCurrencyRow[] {
  const uniq = [...new Set(codes.map((c) => c.toLowerCase()))];
  return uniq.map((code) => ({
    code,
    name: code.toUpperCase(),
    network: guessNetworkFromPayCode(code),
  }));
}

/**
 * NOWPayments `full-currencies` rows sometimes include both a short ticker (`currency: usdc`)
 * and a unique pay slug (`code: usdcbase`). Payment + min-amount APIs need the **unique** slug;
 * otherwise `usd`→`usdc` resolves to one global minimum for every chain.
 */
export function pickPayCodeFromFullCurrencyRow(row: Record<string, unknown>): string {
  const keys = ["pay_currency", "payment_currency", "currency", "code", "ticker", "id"] as const;
  const candidates: string[] = [];
  for (const k of keys) {
    const v = row[k];
    if (typeof v === "string" && v.trim().length > 0) candidates.push(v.trim().toLowerCase());
  }
  const plausible = candidates.filter(
    (s) => s.length >= 3 && s.length <= 64 && /^[a-z0-9]+$/.test(s) && !/^\d+$/.test(s),
  );
  const pool = plausible.length > 0 ? plausible : candidates;
  if (pool.length === 0) return "";
  pool.sort((a, b) => b.length - a.length || a.localeCompare(b));
  return pool[0]!;
}

export function extractRowsFromFullCurrencies(data: unknown): FlatCurrencyRow[] {
  let list: unknown[] = [];
  if (Array.isArray(data)) list = data;
  else if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    if (Array.isArray(o.currencies)) list = o.currencies;
    else if (Array.isArray(o.selectedCurrencies)) list = o.selectedCurrencies;
  }
  const out: FlatCurrencyRow[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const code = pickPayCodeFromFullCurrencyRow(row);
    if (!code) continue;
    const nameRaw = row.name ?? row.pretty_name ?? row.full_name ?? code;
    const name = typeof nameRaw === "string" ? nameRaw.trim() : String(nameRaw);
    const netRaw = row.network ?? row.network_name ?? row.chain ?? row.blockchain;
    const network =
      typeof netRaw === "string" && netRaw.trim().length > 0 ? netRaw.trim() : guessNetworkFromPayCode(code);
    out.push({ code, name: name || code, network });
  }
  return out;
}

export type BuildNetworkPayloadOpts = {
  supportedChainIds?: readonly number[];
  chainRegistry?: Record<string, { name: string; nativeSymbol: string }>;
};

/** Group NOWPayments currencies by supported `chainId`; network `id` is `String(chainId)`. */
export function buildNetworkPayloadFromTagged(
  tagged: TaggedBillingRow[],
  allowlist: Set<string> | null,
  opts?: BuildNetworkPayloadOpts,
): { networks: BillingNetworkOption[]; validCodes: Set<string> } {
  const filtered = allowlist ? tagged.filter((t) => allowlist.has(t.row.code)) : tagged.slice();
  const byChain = new Map<number, FlatCurrencyRow[]>();
  for (const t of filtered) {
    if (!byChain.has(t.chainId)) byChain.set(t.chainId, []);
    byChain.get(t.chainId)!.push(t.row);
  }
  const networks: BillingNetworkOption[] = [];
  const chainRegistry = opts?.chainRegistry ?? getChainRegistryRecord();
  const chainOrder = opts?.supportedChainIds ?? getSupportedChainIds();
  for (const chainId of chainOrder) {
    const coinsRaw = byChain.get(chainId);
    const byCode = new Map<string, FlatCurrencyRow>();
    if (coinsRaw) {
      for (const r of coinsRaw) {
        if (!byCode.has(r.code)) byCode.set(r.code, r);
      }
    }
    const coins: BillingCoinOption[] = [...byCode.values()]
      .sort((a, b) => a.name.localeCompare(b.name, "en") || a.code.localeCompare(b.code, "en"))
      .map((r) => ({
        code: r.code,
        label: `${r.name} (${r.code})`,
      }));
    const meta = chainRegistry[String(chainId)];
    const name = meta?.name ?? `Chain ${chainId}`;
    networks.push({ id: String(chainId), chainId, label: `${name} (${chainId})`, coins });
  }
  const validCodes = new Set(filtered.map((t) => t.row.code));
  return { networks, validCodes };
}

export function pickBillingDefaults(
  defaultPayCurrency: string,
  networks: BillingNetworkOption[],
  validCodes: Set<string>,
): { defaultNetworkId: string | null; defaultPayCurrency: string | null } {
  const defCur = defaultPayCurrency.trim().toLowerCase();
  if (defCur && validCodes.has(defCur)) {
    for (const n of networks) {
      const c = n.coins.find((x) => x.code === defCur);
      if (c) return { defaultNetworkId: n.id, defaultPayCurrency: defCur };
    }
  }
  const firstWithCoins = networks.find((n) => n.coins.length > 0);
  if (!firstWithCoins) return { defaultNetworkId: null, defaultPayCurrency: null };
  return { defaultNetworkId: firstWithCoins.id, defaultPayCurrency: firstWithCoins.coins[0]!.code };
}
