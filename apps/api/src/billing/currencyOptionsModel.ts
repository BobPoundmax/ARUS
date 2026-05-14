export type BillingCoinOption = { code: string; label: string; coinIconUrl?: string | null };
export type BillingNetworkOption = {
  id: string;
  label: string;
  coins: BillingCoinOption[];
  chainIdHint?: number | null;
};
export type BillingCurrencyOptionsPayload = {
  networks: BillingNetworkOption[];
  defaultNetworkId: string | null;
  defaultPayCurrency: string | null;
  minTopUpUsd: number;
  maxTopUpUsd: number;
};

export type FlatCurrencyRow = { code: string; name: string; network: string; coinIconUrl?: string | null };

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

function slugNetworkId(network: string): string {
  const s = network.trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "");
  return s.length > 0 ? s : "other";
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

function pickCoinIconUrl(row: Record<string, unknown>): string | null {
  const keys = ["logo_url", "logo", "image", "icon", "img"] as const;
  for (const k of keys) {
    const v = row[k];
    if (typeof v === "string" && /^https?:\/\//i.test(v.trim())) return v.trim();
  }
  return null;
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
    const codeRaw = row.currency ?? row.ticker ?? row.id;
    const code = typeof codeRaw === "string" ? codeRaw.trim().toLowerCase() : String(codeRaw ?? "").trim().toLowerCase();
    if (!code) continue;
    const nameRaw = row.name ?? row.pretty_name ?? row.full_name ?? code;
    const name = typeof nameRaw === "string" ? nameRaw.trim() : String(nameRaw);
    const netRaw = row.network ?? row.network_name ?? row.chain ?? row.blockchain;
    const network =
      typeof netRaw === "string" && netRaw.trim().length > 0 ? netRaw.trim() : guessNetworkFromPayCode(code);
    out.push({ code, name: name || code, network, coinIconUrl: pickCoinIconUrl(row) });
  }
  return out;
}

export function buildNetworkPayload(
  rows: FlatCurrencyRow[],
  allowlist: Set<string> | null,
  resolveChain?: (row: FlatCurrencyRow) => number | null,
): { networks: BillingNetworkOption[]; validCodes: Set<string> } {
  const filtered = allowlist ? rows.filter((r) => allowlist.has(r.code)) : rows.slice();
  const byNet = new Map<string, FlatCurrencyRow[]>();
  for (const r of filtered) {
    const k = r.network || "Other";
    if (!byNet.has(k)) byNet.set(k, []);
    byNet.get(k)!.push(r);
  }
  const networks: BillingNetworkOption[] = [];
  const netKeys = [...byNet.keys()].sort((a, b) => a.localeCompare(b, "en"));
  const usedIds = new Set<string>();
  for (const label of netKeys) {
    const coinsRaw = byNet.get(label)!;
    const byCode = new Map<string, FlatCurrencyRow>();
    for (const r of coinsRaw) {
      const prev = byCode.get(r.code);
      if (!prev) byCode.set(r.code, r);
      else if (!prev.coinIconUrl && r.coinIconUrl) byCode.set(r.code, r);
    }
    const coins: BillingCoinOption[] = [...byCode.values()]
      .sort((a, b) => a.name.localeCompare(b.name, "en") || a.code.localeCompare(b.code, "en"))
      .map((r) => ({
        code: r.code,
        label: `${r.name} (${r.code})`,
        coinIconUrl: r.coinIconUrl ?? undefined,
      }));
    let chainIdHint: number | null = null;
    if (resolveChain) {
      for (const r of byCode.values()) {
        const cid = resolveChain(r);
        if (cid != null) {
          chainIdHint = cid;
          break;
        }
      }
    }
    let id = slugNetworkId(label);
    let n = 0;
    while (usedIds.has(id)) {
      n += 1;
      id = `${slugNetworkId(label)}-${n}`;
    }
    usedIds.add(id);
    networks.push({ id, label, coins, chainIdHint });
  }
  const validCodes = new Set(filtered.map((r) => r.code));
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
  const firstNet = networks[0];
  if (!firstNet || firstNet.coins.length === 0) return { defaultNetworkId: null, defaultPayCurrency: null };
  return { defaultNetworkId: firstNet.id, defaultPayCurrency: firstNet.coins[0]!.code };
}
