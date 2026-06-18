import { asc, eq } from "drizzle-orm";
import {
  ALL_TOKEN_SYMBOLS,
  isTokenSymbol,
  UNISWAP_V3_ADDRESSES,
  type TokenInfo,
  type TokenSymbol,
  type UniswapV3ChainAddresses,
} from "@arus/contracts";
import type { createDb } from "../db/client.js";
import { networks, pairs, pools, tokens } from "../db/schema.js";

export type Db = ReturnType<typeof createDb>;

export type RegistryNetwork = {
  chainId: number;
  name: string;
  nativeSymbol: string;
  sortOrder: number;
  enabled: boolean;
};

type RegistryTokenRow = {
  id: string;
  chainId: number;
  symbol: string;
  address: string;
  decimals: number;
  sortOrder: number;
  tier: string;
  uiLabel: string | null;
};

type RegistryPairRow = {
  id: string;
  chainId: number;
  token0Id: string;
  token1Id: string;
  uiLabel: string;
};

type RegistryPoolRow = {
  pairId: string;
  fee: number;
  poolAddress: string;
  enabled: boolean;
};

let cache: {
  loadedAt: number;
  networks: RegistryNetwork[];
  tokensByChain: Map<number, RegistryTokenRow[]>;
  pairsByChain: Map<number, RegistryPairRow[]>;
  poolsByPairId: Map<string, RegistryPoolRow[]>;
  tokenById: Map<string, RegistryTokenRow>;
} | null = null;

const CACHE_TTL_MS = 5 * 60 * 1000;

function toTokenInfo(row: RegistryTokenRow): TokenInfo {
  return {
    symbol: row.symbol as TokenSymbol,
    address: row.address as `0x${string}`,
    decimals: row.decimals,
    uiLabel: row.uiLabel ?? undefined,
    tier: row.tier as "core" | "extended",
    sortOrder: row.sortOrder,
  };
}

export async function loadRegistry(db: Db, force = false): Promise<void> {
  if (!force && cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) return;

  const netRows = await db
    .select()
    .from(networks)
    .where(eq(networks.enabled, true))
    .orderBy(asc(networks.sortOrder));

  const tokenRows = await db.select().from(tokens).where(eq(tokens.enabled, true));
  const pairRows = await db.select().from(pairs);
  const poolRows = await db.select().from(pools).where(eq(pools.enabled, true));

  const tokensByChain = new Map<number, RegistryTokenRow[]>();
  const tokenById = new Map<string, RegistryTokenRow>();
  for (const t of tokenRows) {
    const row: RegistryTokenRow = {
      id: t.id,
      chainId: t.chainId,
      symbol: t.symbol,
      address: t.address,
      decimals: t.decimals,
      sortOrder: t.sortOrder,
      tier: t.tier,
      uiLabel: t.uiLabel,
    };
    tokenById.set(t.id, row);
    const list = tokensByChain.get(t.chainId) ?? [];
    list.push(row);
    tokensByChain.set(t.chainId, list);
  }
  for (const list of tokensByChain.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder);
  }

  const pairsByChain = new Map<number, RegistryPairRow[]>();
  for (const p of pairRows) {
    const row: RegistryPairRow = {
      id: p.id,
      chainId: p.chainId,
      token0Id: p.token0Id,
      token1Id: p.token1Id,
      uiLabel: p.uiLabel,
    };
    const list = pairsByChain.get(p.chainId) ?? [];
    list.push(row);
    pairsByChain.set(p.chainId, list);
  }

  const poolsByPairId = new Map<string, RegistryPoolRow[]>();
  for (const p of poolRows) {
    const row: RegistryPoolRow = {
      pairId: p.pairId,
      fee: p.fee,
      poolAddress: p.poolAddress,
      enabled: p.enabled,
    };
    const list = poolsByPairId.get(p.pairId) ?? [];
    list.push(row);
    poolsByPairId.set(p.pairId, list);
  }
  for (const list of poolsByPairId.values()) {
    list.sort((a, b) => b.fee - a.fee);
  }

  cache = {
    loadedAt: Date.now(),
    networks: netRows.map((n) => ({
      chainId: n.chainId,
      name: n.name,
      nativeSymbol: n.nativeSymbol,
      sortOrder: n.sortOrder,
      enabled: n.enabled,
    })),
    tokensByChain,
    pairsByChain,
    poolsByPairId,
    tokenById,
  };
}

function requireCache(): NonNullable<typeof cache> {
  if (!cache) throw new Error("registry_not_loaded");
  return cache;
}

/** @internal Minimal registry seed for unit tests (token meta / USD helpers). */
export function seedRegistryCacheForTests(rows: {
  chainId: number;
  tokens: Array<{ symbol: string; address: string; decimals: number }>;
}): void {
  const tokenRows: RegistryTokenRow[] = rows.tokens.map((t, i) => ({
    id: `test-token-${i}`,
    chainId: rows.chainId,
    symbol: t.symbol,
    address: t.address,
    decimals: t.decimals,
    sortOrder: i,
    tier: "core",
    uiLabel: null,
  }));
  cache = {
    loadedAt: Date.now(),
    networks: [
      {
        chainId: rows.chainId,
        name: "Test",
        nativeSymbol: "ETH",
        sortOrder: 0,
        enabled: true,
      },
    ],
    tokensByChain: new Map([[rows.chainId, tokenRows]]),
    pairsByChain: new Map(),
    poolsByPairId: new Map(),
    tokenById: new Map(tokenRows.map((t) => [t.id, t])),
  };
  const contracts = UNISWAP_V3_ADDRESSES[rows.chainId];
  if (contracts) contractCache.set(rows.chainId, contracts);
}

export function getNetworks(): RegistryNetwork[] {
  return [...requireCache().networks];
}

export function getSupportedChainIds(): readonly number[] {
  return requireCache().networks.map((n) => n.chainId);
}

export function isSupportedChainId(chainId: number): boolean {
  return getSupportedChainIds().includes(chainId);
}

export function getChainMeta(chainId: number): { name: string; nativeSymbol: string } | null {
  const n = requireCache().networks.find((x) => x.chainId === chainId);
  if (!n) return null;
  return { name: n.name, nativeSymbol: n.nativeSymbol };
}

export function getChainRegistryRecord(): Record<string, { name: string; nativeSymbol: string }> {
  const out: Record<string, { name: string; nativeSymbol: string }> = {};
  for (const n of requireCache().networks) {
    out[String(n.chainId)] = { name: n.name, nativeSymbol: n.nativeSymbol };
  }
  return out;
}

export function getTokens(chainId: number): TokenInfo[] {
  const list = requireCache().tokensByChain.get(chainId) ?? [];
  return list.map(toTokenInfo);
}

export function getTokenBySymbol(chainId: number, symbol: TokenSymbol): TokenInfo | null {
  const list = requireCache().tokensByChain.get(chainId) ?? [];
  const row = list.find((t) => t.symbol === symbol);
  return row ? toTokenInfo(row) : null;
}

const contractCache = new Map<number, UniswapV3ChainAddresses>();

function getUniswapV3AddressesFromDb(chainId: number): UniswapV3ChainAddresses {
  const hit = contractCache.get(chainId);
  if (hit) return hit;
  throw new Error(`registry_contracts_not_cached:${chainId}`);
}

export async function hydrateRegistryContracts(db: Db): Promise<void> {
  const rows = await db.select().from(networks).where(eq(networks.enabled, true));
  contractCache.clear();
  for (const n of rows) {
    if (n.factory && n.nonfungiblePositionManager && n.swapRouter02 && n.quoterV2) {
      contractCache.set(n.chainId, {
        factory: n.factory as `0x${string}`,
        nonfungiblePositionManager: n.nonfungiblePositionManager as `0x${string}`,
        swapRouter02: n.swapRouter02 as `0x${string}`,
        quoterV2: n.quoterV2 as `0x${string}`,
      });
    }
  }
}

export function getUniswapV3Addresses(chainId: number): UniswapV3ChainAddresses {
  return getUniswapV3AddressesFromDb(chainId);
}

export { isTokenSymbol, ALL_TOKEN_SYMBOLS };

export type RegistryPairDto = {
  id: string;
  label: string;
  tokenA: TokenSymbol;
  tokenB: TokenSymbol;
  fees: number[];
};

export function getPairsForChain(chainId: number): RegistryPairDto[] {
  const c = requireCache();
  const pairList = c.pairsByChain.get(chainId) ?? [];
  const out: RegistryPairDto[] = [];
  for (const p of pairList) {
    const t0 = c.tokenById.get(p.token0Id);
    const t1 = c.tokenById.get(p.token1Id);
    if (!t0 || !t1) continue;
    const poolList = c.poolsByPairId.get(p.id) ?? [];
    if (poolList.length === 0) continue;
    out.push({
      id: p.id,
      label: p.uiLabel,
      tokenA: t0.symbol as TokenSymbol,
      tokenB: t1.symbol as TokenSymbol,
      fees: poolList.map((x) => x.fee),
    });
  }
  return out;
}

export function getFeesForPairSymbols(
  chainId: number,
  symbolA: TokenSymbol,
  symbolB: TokenSymbol,
): number[] {
  const pairsList = getPairsForChain(chainId);
  const a = symbolA;
  const b = symbolB;
  const hit = pairsList.find(
    (p) => (p.tokenA === a && p.tokenB === b) || (p.tokenA === b && p.tokenB === a),
  );
  return hit?.fees ?? [];
}

export function getPoolAddress(
  chainId: number,
  symbolA: TokenSymbol,
  symbolB: TokenSymbol,
  fee: number,
): `0x${string}` | null {
  const c = requireCache();
  const infoA = getTokenBySymbol(chainId, symbolA);
  const infoB = getTokenBySymbol(chainId, symbolB);
  if (!infoA || !infoB) return null;
  const idA = findTokenId(c, chainId, symbolA);
  const idB = findTokenId(c, chainId, symbolB);
  if (!idA || !idB) return null;
  const [token0Id, token1Id] =
    infoA.address.toLowerCase() < infoB.address.toLowerCase() ? [idA, idB] : [idB, idA];
  const pairList = c.pairsByChain.get(chainId) ?? [];
  const pair = pairList.find((p) => p.token0Id === token0Id && p.token1Id === token1Id);
  if (!pair) return null;
  const pool = (c.poolsByPairId.get(pair.id) ?? []).find((p) => p.fee === fee);
  return pool ? (pool.poolAddress as `0x${string}`) : null;
}

function findTokenId(
  c: NonNullable<typeof cache>,
  chainId: number,
  symbol: TokenSymbol,
): string | null {
  const row = (c.tokensByChain.get(chainId) ?? []).find((t) => t.symbol === symbol);
  return row?.id ?? null;
}
