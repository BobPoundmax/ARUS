import { and, eq, isNull } from "drizzle-orm";
import { createWalletClient, http, isAddress, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Db } from "../../db/client.js";
import { positionDelegations, positions, wallets } from "../../db/schema.js";
import { arusRebalanceDelegateAbi } from "../../lib/delegateContract.js";
import type { Env } from "../../lib/env.js";
import { getChain, getPublicClient, getRpcUrls } from "../../lib/rpc.js";
import { getRebalanceDelegateAddressFromEnv } from "../../lib/delegationConfig.js";
import { prepareDelegationGrants } from "./prepareDelegation.js";

function syncSnapshotFromAutomation(automation: unknown): Record<string, unknown> | null {
  const o = automation && typeof automation === "object" ? (automation as Record<string, unknown>) : null;
  const s = o?.syncSnapshot;
  return s && typeof s === "object" ? (s as Record<string, unknown>) : null;
}

export async function getActiveDelegationForPosition(db: Db, positionId: string) {
  const [row] = await db
    .select()
    .from(positionDelegations)
    .where(and(eq(positionDelegations.positionId, positionId), eq(positionDelegations.status, "active")))
    .limit(1);
  return row ?? null;
}

export async function verifyOnChainGrants(
  publicClient: PublicClient,
  args: {
    delegateAddress: `0x${string}`;
    user: `0x${string}`;
    token0: `0x${string}`;
    token1: `0x${string}`;
    maxSpend0: bigint;
    maxSpend1: bigint;
  },
): Promise<boolean> {
  const ok = await publicClient.readContract({
    address: args.delegateAddress,
    abi: arusRebalanceDelegateAbi,
    functionName: "verifyGrants",
    args: [args.user, args.token0, args.token1, args.maxSpend0, args.maxSpend1],
  });
  return ok;
}

export async function registerDelegationOnChain(
  env: Env,
  args: {
    chainId: number;
    delegateAddress: `0x${string}`;
    user: `0x${string}`;
    nftTokenId: bigint;
    token0: `0x${string}`;
    token1: `0x${string}`;
    fee: number;
    maxSpend0: bigint;
    maxSpend1: bigint;
  },
): Promise<bigint> {
  const pk = env.REBALANCE_RELAYER_PRIVATE_KEY;
  if (!pk) throw new Error("relayer_not_configured");
  const chain = getChain(args.chainId);
  if (!chain) throw new Error("unsupported_chain");
  const account = privateKeyToAccount(pk as `0x${string}`);
  const urls = getRpcUrls(args.chainId, env);
  const walletClient = createWalletClient({
    account,
    chain,
    transport: http(urls[0]),
  });
  const publicClient = getPublicClient(args.chainId, env);
  const nextBefore = await publicClient.readContract({
    address: args.delegateAddress,
    abi: arusRebalanceDelegateAbi,
    functionName: "nextDelegationId",
  });
  const hash = await walletClient.writeContract({
    address: args.delegateAddress,
    abi: arusRebalanceDelegateAbi,
    functionName: "registerDelegation",
    args: [
      args.user,
      args.nftTokenId,
      args.token0,
      args.token1,
      args.fee,
      args.maxSpend0,
      args.maxSpend1,
    ],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("register_delegation_reverted");
  const nextAfter = await publicClient.readContract({
    address: args.delegateAddress,
    abi: arusRebalanceDelegateAbi,
    functionName: "nextDelegationId",
  });
  if (nextAfter > nextBefore) return nextBefore;
  return nextBefore;
}

export async function confirmPositionDelegation(
  db: Db,
  env: Env,
  args: { userId: string; positionId: string },
): Promise<{ ok: true; onChainDelegationId: string } | { error: string }> {
  const [p] = await db
    .select()
    .from(positions)
    .where(and(eq(positions.id, args.positionId), eq(positions.userId, args.userId)))
    .limit(1);
  if (!p) return { error: "not_found" };

  const [w] = await db
    .select()
    .from(wallets)
    .where(and(eq(wallets.userId, args.userId), isNull(wallets.revokedAt)))
    .limit(1);
  if (!w || w.mode !== "wc") return { error: "wc_wallet_required" };
  if (!isAddress(w.executorAddress)) return { error: "bad_wallet" };

  const sync = syncSnapshotFromAutomation(p.automation);
  if (!sync) return { error: "missing_sync_snapshot" };

  const prepared = prepareDelegationGrants({
    env,
    chainId: p.chainId,
    executorAddress: w.executorAddress as `0x${string}`,
    syncSnapshot: sync,
  });
  if ("error" in prepared) return { error: prepared.error };

  const token0 = String(sync.token0) as `0x${string}`;
  const token1 = String(sync.token1) as `0x${string}`;
  const fee = Number(sync.fee ?? 3000);
  const maxSpend0 = BigInt(prepared.caps.maxSpend0);
  const maxSpend1 = BigInt(prepared.caps.maxSpend1);

  const publicClient = getPublicClient(p.chainId, env);
  const grantsOk = await verifyOnChainGrants(publicClient, {
    delegateAddress: prepared.delegateAddress,
    user: w.executorAddress as `0x${string}`,
    token0,
    token1,
    maxSpend0,
    maxSpend1,
  });
  if (!grantsOk) return { error: "delegation_grants_missing" };

  const onChainId = await registerDelegationOnChain(env, {
    chainId: p.chainId,
    delegateAddress: prepared.delegateAddress,
    user: w.executorAddress as `0x${string}`,
    nftTokenId: BigInt(p.nftTokenId),
    token0,
    token1,
    fee,
    maxSpend0,
    maxSpend1,
  });

  await db
    .update(positionDelegations)
    .set({ status: "revoked", revokedAt: new Date() })
    .where(
      and(eq(positionDelegations.positionId, args.positionId), eq(positionDelegations.status, "active")),
    );

  await db.insert(positionDelegations).values({
    positionId: args.positionId,
    userId: args.userId,
    chainId: p.chainId,
    delegateAddress: prepared.delegateAddress,
    onChainDelegationId: onChainId.toString(),
    nftTokenId: p.nftTokenId,
    token0,
    token1,
    fee,
    maxSpend0: prepared.caps.maxSpend0,
    maxSpend1: prepared.caps.maxSpend1,
    spent0: "0",
    spent1: "0",
    status: "active",
  });

  return { ok: true, onChainDelegationId: onChainId.toString() };
}

export async function revokePositionDelegation(
  db: Db,
  env: Env,
  args: { userId: string; positionId: string },
): Promise<{ ok: true } | { error: string }> {
  const del = await getActiveDelegationForPosition(db, args.positionId);
  if (!del || del.userId !== args.userId) return { error: "delegation_not_found" };

  if (env.REBALANCE_RELAYER_PRIVATE_KEY && isAddress(del.delegateAddress)) {
    try {
      const pk = env.REBALANCE_RELAYER_PRIVATE_KEY as `0x${string}`;
      const chain = getChain(del.chainId);
      if (chain) {
        const account = privateKeyToAccount(pk);
        const urls = getRpcUrls(del.chainId, env);
        const walletClient = createWalletClient({
          account,
          chain,
          transport: http(urls[0]),
        });
        await walletClient.writeContract({
          address: del.delegateAddress as `0x${string}`,
          abi: arusRebalanceDelegateAbi,
          functionName: "revokeDelegation",
          args: [BigInt(del.onChainDelegationId)],
        });
      }
    } catch {
      /* best-effort on-chain revoke */
    }
  }

  await db
    .update(positionDelegations)
    .set({ status: "revoked", revokedAt: new Date() })
    .where(eq(positionDelegations.id, del.id));

  return { ok: true };
}
