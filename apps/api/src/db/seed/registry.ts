#!/usr/bin/env tsx
/**
 * Idempotent registry seed: networks, core tokens, pool discovery, extended pool-gated tokens.
 * Usage: npm run db:seed -w @arus/api
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { STANDARD_UNISWAP_V3_FEE_TIERS } from "@arus/contracts";
import { createDb } from "../client.js";
import { networks, pairs, pools, tokens } from "../schema.js";
import { loadEnv } from "../../lib/env.js";
import { getPublicClient } from "../../lib/rpc.js";
import { factoryAbi } from "../../services/uniswap/abis.js";
import { NETWORK_SEEDS } from "./networkConfig.js";
import {
  CORE_PAIR_SYMBOLS,
  EXTENDED_SYMBOLS,
  TOKEN_CANDIDATES_BY_CHAIN,
  type TokenCandidate,
} from "./tokenCandidates.js";
import { isZeroPoolAddress, pairUiLabel, sortTokenAddresses } from "./registryHelpers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "../../../../../.env") });

type Db = ReturnType<typeof createDb>;

type TokenRow = {
  id: string;
  symbol: string;
  address: string;
};

async function upsertNetwork(db: Db, seed: (typeof NETWORK_SEEDS)[number]) {
  await db
    .insert(networks)
    .values({
      chainId: seed.chainId,
      name: seed.name,
      nativeSymbol: seed.nativeSymbol,
      sortOrder: seed.sortOrder,
      enabled: seed.enabled,
      factory: seed.factory ?? null,
      nonfungiblePositionManager: seed.nonfungiblePositionManager ?? null,
      swapRouter02: seed.swapRouter02 ?? null,
      quoterV2: seed.quoterV2 ?? null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: networks.chainId,
      set: {
        name: seed.name,
        nativeSymbol: seed.nativeSymbol,
        sortOrder: seed.sortOrder,
        enabled: seed.enabled,
        factory: seed.factory ?? null,
        nonfungiblePositionManager: seed.nonfungiblePositionManager ?? null,
        swapRouter02: seed.swapRouter02 ?? null,
        quoterV2: seed.quoterV2 ?? null,
        updatedAt: new Date(),
      },
    });
}

async function upsertToken(db: Db, chainId: number, c: TokenCandidate): Promise<string> {
  const [row] = await db
    .insert(tokens)
    .values({
      chainId,
      symbol: c.symbol,
      address: c.address.toLowerCase(),
      decimals: c.decimals,
      sortOrder: c.sortOrder,
      tier: c.tier,
      uiLabel: c.uiLabel ?? null,
      enabled: true,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [tokens.chainId, tokens.symbol],
      set: {
        address: c.address.toLowerCase(),
        decimals: c.decimals,
        sortOrder: c.sortOrder,
        tier: c.tier,
        uiLabel: c.uiLabel ?? null,
        enabled: true,
        updatedAt: new Date(),
      },
    })
    .returning({ id: tokens.id });
  return row!.id;
}

async function discoverPoolsForPair(
  factory: `0x${string}`,
  token0: `0x${string}`,
  token1: `0x${string}`,
  chainId: number,
  env: ReturnType<typeof loadEnv>,
): Promise<{ fee: number; poolAddress: `0x${string}` }[]> {
  const client = getPublicClient(chainId, env);
  const found: { fee: number; poolAddress: `0x${string}` }[] = [];
  for (const fee of STANDARD_UNISWAP_V3_FEE_TIERS) {
    try {
      const pool = await client.readContract({
        address: factory,
        abi: factoryAbi,
        functionName: "getPool",
        args: [token0, token1, fee],
      });
      if (pool && !isZeroPoolAddress(pool)) {
        found.push({ fee, poolAddress: pool });
      }
    } catch {
      /* RPC or contract error — skip tier */
    }
  }
  return found;
}

async function upsertPairAndPools(
  db: Db,
  chainId: number,
  token0Row: TokenRow,
  token1Row: TokenRow,
  uiLabel: string,
  factory: `0x${string}`,
  env: ReturnType<typeof loadEnv>,
): Promise<boolean> {
  const [t0, t1] =
    token0Row.address.toLowerCase() < token1Row.address.toLowerCase()
      ? [token0Row, token1Row]
      : [token1Row, token0Row];

  const poolHits = await discoverPoolsForPair(
    factory,
    t0.address as `0x${string}`,
    t1.address as `0x${string}`,
    chainId,
    env,
  );
  if (poolHits.length === 0) return false;

  const [pairRow] = await db
    .insert(pairs)
    .values({
      chainId,
      token0Id: t0.id,
      token1Id: t1.id,
      uiLabel,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [pairs.chainId, pairs.token0Id, pairs.token1Id],
      set: { uiLabel, updatedAt: new Date() },
    })
    .returning({ id: pairs.id });

  const pairId = pairRow!.id;
  for (const { fee, poolAddress } of poolHits) {
    await db
      .insert(pools)
      .values({
        pairId,
        fee,
        poolAddress: poolAddress.toLowerCase(),
        enabled: true,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [pools.pairId, pools.fee],
        set: {
          poolAddress: poolAddress.toLowerCase(),
          enabled: true,
          updatedAt: new Date(),
        },
      });
  }
  return true;
}

async function seedChain(db: Db, chainId: number, env: ReturnType<typeof loadEnv>) {
  const net = NETWORK_SEEDS.find((n) => n.chainId === chainId);
  if (!net?.factory || !net.enabled) {
    console.log(`[seed] skip chain ${chainId} (no factory or disabled)`);
    return;
  }

  const candidates = TOKEN_CANDIDATES_BY_CHAIN[chainId];
  if (!candidates?.length) {
    console.log(`[seed] no token candidates for chain ${chainId}`);
    return;
  }

  const coreCandidates = candidates.filter((c) => c.tier === "core");
  const extendedCandidates = candidates.filter((c) => c.tier === "extended");

  const bySymbol = new Map<string, TokenRow>();

  for (const c of coreCandidates) {
    const id = await upsertToken(db, chainId, c);
    bySymbol.set(c.symbol, { id, symbol: c.symbol, address: c.address.toLowerCase() });
  }

  for (const [symA, symB] of CORE_PAIR_SYMBOLS) {
    const a = bySymbol.get(symA);
    const b = bySymbol.get(symB);
    if (!a || !b) continue;
    const ok = await upsertPairAndPools(
      db,
      chainId,
      a,
      b,
      pairUiLabel(symA, symB),
      net.factory,
      env,
    );
    console.log(`[seed] chain ${chainId} core pair ${symA}/${symB}: ${ok ? "pools ok" : "no pools"}`);
  }

  for (const ext of extendedCandidates) {
    let admitted = false;
    const probeAgainst = [...bySymbol.values()];

    for (const other of probeAgainst) {
      if (other.symbol === ext.symbol) continue;
      const [addr0, addr1] = sortTokenAddresses(ext.address, other.address as `0x${string}`);
      const hits = await discoverPoolsForPair(net.factory, addr0, addr1, chainId, env);
      if (hits.length > 0) {
        admitted = true;
        break;
      }
    }

    if (!admitted) {
      console.log(`[seed] chain ${chainId} skip extended ${ext.symbol} (no pools)`);
      continue;
    }

    const id = await upsertToken(db, chainId, ext);
    const extRow: TokenRow = { id, symbol: ext.symbol, address: ext.address.toLowerCase() };
    bySymbol.set(ext.symbol, extRow);
    console.log(`[seed] chain ${chainId} admitted extended ${ext.symbol}`);

    for (const other of bySymbol.values()) {
      if (other.symbol === ext.symbol) continue;
      const symA = ext.symbol as (typeof EXTENDED_SYMBOLS)[number];
      const symB = other.symbol;
      const label =
        ext.symbol < other.symbol
          ? pairUiLabel(ext.symbol as never, symB as never)
          : pairUiLabel(symB as never, ext.symbol as never);
      await upsertPairAndPools(db, chainId, extRow, other, label, net.factory, env);
    }
  }
}

export async function runRegistrySeed(databaseUrl: string): Promise<void> {
  const env = loadEnv();
  if (env.DATABASE_URL !== databaseUrl) {
    process.env.DATABASE_URL = databaseUrl;
  }
  const db = createDb(loadEnv());

  console.log("[seed] upserting networks…");
  for (const n of NETWORK_SEEDS) {
    await upsertNetwork(db, n);
  }

  const chainIds = NETWORK_SEEDS.filter((n) => n.enabled && n.factory).map((n) => n.chainId);
  for (const chainId of chainIds) {
    console.log(`[seed] chain ${chainId}…`);
    try {
      await seedChain(db, chainId, loadEnv());
    } catch (e) {
      console.warn(`[seed] chain ${chainId} failed:`, e instanceof Error ? e.message : e);
    }
  }

  console.log("[seed] done");
}

const isMain = process.argv[1]?.includes("registry.ts");
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL required");
    process.exit(1);
  }
  await runRegistrySeed(url);
  process.exit(0);
}
