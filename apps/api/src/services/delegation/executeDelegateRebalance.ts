import { createWalletClient, http, type TransactionReceipt } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { arusRebalanceDelegateAbi } from "../../lib/delegateContract.js";
import type { Env } from "../../lib/env.js";
import { getChain, getPublicClient, getRpcUrls } from "../../lib/rpc.js";
import type { RebalanceEncodedCall } from "../uniswap/rebalanceCalls.js";
import { planDelegateExecution } from "./planDelegateExecution.js";

export type DelegateTxResult = {
  txHashes: string[];
  receipts: TransactionReceipt[];
};

export async function executeDelegateRebalanceBatch(
  env: Env,
  args: {
    chainId: number;
    delegateAddress: `0x${string}`;
    onChainDelegationId: bigint;
    calls: RebalanceEncodedCall[];
  },
): Promise<DelegateTxResult> {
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

  const plan = planDelegateExecution(args.calls);
  const txHashes: string[] = [];
  const receipts: TransactionReceipt[] = [];

  for (const fund of plan.fundFromUser) {
    const hash = await walletClient.writeContract({
      address: args.delegateAddress,
      abi: arusRebalanceDelegateAbi,
      functionName: "fundFromUser",
      args: [args.onChainDelegationId, fund.token, fund.amount],
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`fund_from_user_reverted:${hash}`);
    txHashes.push(hash);
    receipts.push(receipt);
  }

  if (plan.calls.length > 0) {
    const hash = await walletClient.writeContract({
      address: args.delegateAddress,
      abi: arusRebalanceDelegateAbi,
      functionName: "rebalance",
      args: [
        args.onChainDelegationId,
        plan.calls.map((c) => ({ to: c.to, value: c.value, data: c.data })),
      ],
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`delegate_rebalance_reverted:${hash}`);
    txHashes.push(hash);
    receipts.push(receipt);
  }

  return { txHashes, receipts };
}

export async function rotateDelegateTokenId(
  env: Env,
  args: {
    chainId: number;
    delegateAddress: `0x${string}`;
    onChainDelegationId: bigint;
    newTokenId: bigint;
  },
): Promise<DelegateTxResult> {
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
  const hash = await walletClient.writeContract({
    address: args.delegateAddress,
    abi: arusRebalanceDelegateAbi,
    functionName: "rotateTokenId",
    args: [args.onChainDelegationId, args.newTokenId],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`rotate_token_id_reverted:${hash}`);
  return { txHashes: [hash], receipts: [receipt] };
}
