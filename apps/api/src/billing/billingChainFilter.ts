import { SUPPORTED_CHAIN_IDS, type SupportedChainId } from "@arus/contracts";
import type { FlatCurrencyRow } from "./currencyOptionsModel.js";

const SUPPORTED = new Set<number>(SUPPORTED_CHAIN_IDS);

/** Pay codes we never treat as ARUS-supported chains (BSC, TRON, etc.). */
function isExcludedPayCode(code: string): boolean {
  const c = code.toLowerCase();
  if (c.includes("trc")) return true;
  if (c.includes("trx") && !c.includes("matrix")) return true;
  if (c.includes("bsc") || c.includes("bep")) return true;
  if (c.includes("bnbbsc")) return true;
  if (c.includes("sol") || c.includes("spl")) return true;
  if (c === "btc" || c.startsWith("btc") || c.includes("bitcoin")) return true;
  if (!c.includes("polygon") && c.includes("ton")) return true;
  if (c.includes("doge")) return true;
  if (c.includes("ltc") || c.includes("litecoin")) return true;
  return false;
}

function chainFromNetworkString(networkRaw: string): SupportedChainId | null {
  const s = networkRaw.trim().toLowerCase();
  if (!s) return null;
  if (/\b(bsc|bnb\s*smart|binance\s*smart)\b/.test(s)) return null;
  if (/\b(tron|trx|trc)\b/.test(s)) return null;
  if (/\b(solana|spl)\b/.test(s)) return null;
  if (/\b(bitcoin|btc)\b/.test(s)) return null;
  if (/\bton\b/.test(s)) return null;
  if (/\b(polygon|matic)\b/.test(s)) return 137;
  if (/\b(arbitrum|arb\s*one)\b/.test(s) || s === "arb") return 42161;
  if (/\b(optimism|op\s*mainnet)\b/.test(s) || s === "op") return 10;
  if (/\bbase\b/.test(s)) return 8453;
  if (/\b(ethereum|eth|erc20|mainnet)\b/.test(s)) return 1;
  return null;
}

function chainFromPayCode(code: string): SupportedChainId | null {
  const c = code.toLowerCase();
  if (isExcludedPayCode(c)) return null;
  if (c.includes("matic") || c.includes("polygon")) return 137;
  if (c.includes("arbitrum") || c.includes("arb")) return 42161;
  if (c.includes("optimism") || c.includes("optim") || c.includes("opeth")) return 10;
  if (c.endsWith("op") && c.length >= 5) return 10;
  if (c.includes("base") && !c.includes("coinbase")) return 8453;
  if (c.includes("zksync") || c.includes("linea") || c.includes("scroll") || c.includes("blast")) return null;
  if (c === "eth") return 1;
  if (c.includes("erc20")) return 1;
  return null;
}

export function resolveBillingRowChainId(row: FlatCurrencyRow): SupportedChainId | null {
  const fromNet = chainFromNetworkString(row.network);
  if (fromNet !== null && SUPPORTED.has(fromNet)) return fromNet;
  const fromCode = chainFromPayCode(row.code);
  if (fromCode !== null && SUPPORTED.has(fromCode)) return fromCode;
  if (row.network === "Ethereum / L2") {
    return chainFromPayCode(row.code);
  }
  return null;
}

export function isBillingRowOnSupportedChain(row: FlatCurrencyRow): boolean {
  return resolveBillingRowChainId(row) !== null;
}

export function filterBillingRowsForSupportedChains(rows: FlatCurrencyRow[]): FlatCurrencyRow[] {
  return rows.filter(isBillingRowOnSupportedChain);
}
