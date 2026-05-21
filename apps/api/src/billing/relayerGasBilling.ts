import {
  applyUsdEstimateBuffer,
  sumGasCostWei,
  txGasCostWei,
  usdCreditBalanceCoversEstimate,
  weiToUsdCreditDebitAmount,
  type GasReceiptLike,
} from "@arus/domain";
import { eq } from "drizzle-orm";
import { privateKeyToAccount } from "viem/accounts";
import type { Address, PublicClient, TransactionReceipt } from "viem";
import type { Db } from "../db/client.js";
import { accountLedgerEntries } from "../db/schema.js";
import type { Env } from "../lib/env.js";
import { arusRebalanceDelegateAbi } from "../lib/delegateContract.js";
import type { DelegateExecutionPlan } from "../services/delegation/planDelegateExecution.js";
import { getNativeUsdRate, type NativeUsdRateRow } from "./nativeUsdRates.js";

export class InsufficientCreditForGasError extends Error {
  readonly code = "insufficient_credit_for_gas" as const;
  constructor() {
    super("insufficient_credit_for_gas");
  }
}

export function relayerGasEstimateBufferBps(): number {
  const raw = process.env.RELAYER_GAS_ESTIMATE_BUFFER_BPS;
  if (raw === undefined || raw === "") return 1500;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 1500;
}

export function assertSufficientCreditForEstimatedGas(
  balanceStr: string,
  estimateUsd: string,
): void {
  if (!usdCreditBalanceCoversEstimate(balanceStr, estimateUsd)) {
    throw new InsufficientCreditForGasError();
  }
}

export async function debitRelayerGasUsd(
  db: Db,
  params: {
    userId: string;
    chainId: number;
    jobId: string;
    positionId: string;
    txHash: string;
    gasWei: bigint;
    rate: NativeUsdRateRow;
  },
): Promise<boolean> {
  const amount = weiToUsdCreditDebitAmount(params.gasWei, params.rate.usdPerNative);
  if (amount === "0" || amount === "-0") return false;

  await db
    .insert(accountLedgerEntries)
    .values({
      userId: params.userId,
      amount,
      currency: "USD_CREDIT",
      type: "relayer_gas_rebalance",
      idempotencyKey: `gas:rebalance:${params.chainId}:${params.txHash}`,
      reference: {
        positionId: params.positionId,
        jobId: params.jobId,
        chainId: params.chainId,
        txHash: params.txHash,
        gasWei: params.gasWei.toString(),
        usdPerNative: params.rate.usdPerNative,
        nativeSymbol: params.rate.nativeSymbol,
        rateSource: params.rate.source,
      },
    })
    .onConflictDoNothing({ target: accountLedgerEntries.idempotencyKey });
  return true;
}

export async function debitRelayerGasFromReceipts(
  db: Db,
  params: {
    userId: string;
    chainId: number;
    jobId: string;
    positionId: string;
    receipts: { hash: string; receipt: GasReceiptLike }[];
    rate: NativeUsdRateRow;
  },
): Promise<void> {
  for (const { hash, receipt } of params.receipts) {
    const gasWei = txGasCostWei(receipt);
    if (gasWei <= 0n) continue;
    await debitRelayerGasUsd(db, {
      userId: params.userId,
      chainId: params.chainId,
      jobId: params.jobId,
      positionId: params.positionId,
      txHash: hash,
      gasWei,
      rate: params.rate,
    });
  }
}

function receiptToGasLike(receipt: TransactionReceipt): GasReceiptLike {
  const ext = receipt as TransactionReceipt & { l1Fee?: bigint | null };
  return {
    gasUsed: receipt.gasUsed,
    effectiveGasPrice: receipt.effectiveGasPrice,
    l1Fee: ext.l1Fee ?? null,
  };
}

export async function estimateDelegateRebalanceGasUsd(
  publicClient: PublicClient,
  env: Env,
  args: {
    delegateAddress: `0x${string}`;
    onChainDelegationId: bigint;
    plan: DelegateExecutionPlan;
    includeRotate: boolean;
    rate: NativeUsdRateRow;
  },
): Promise<string> {
  let totalWei = 0n;
  const feeData = await publicClient.estimateFeesPerGas().catch(() => null);
  const gasPrice =
    feeData?.maxFeePerGas ?? (await publicClient.getGasPrice().catch(() => 1_000_000_000n));

  const relayerPk = env.REBALANCE_RELAYER_PRIVATE_KEY;
  const relayerAccount: Address | undefined = relayerPk
    ? privateKeyToAccount(relayerPk as `0x${string}`).address
    : undefined;

  for (const fund of args.plan.fundFromUser) {
    const gas = await publicClient.estimateContractGas({
      address: args.delegateAddress,
      abi: arusRebalanceDelegateAbi,
      functionName: "fundFromUser",
      args: [args.onChainDelegationId, fund.token, fund.amount],
      account: relayerAccount,
    });
    totalWei += gas * gasPrice;
  }

  if (args.plan.calls.length > 0) {
    const gas = await publicClient.estimateContractGas({
      address: args.delegateAddress,
      abi: arusRebalanceDelegateAbi,
      functionName: "rebalance",
      args: [
        args.onChainDelegationId,
        args.plan.calls.map((c) => ({ to: c.to, value: c.value, data: c.data })),
      ],
      account: relayerAccount,
    });
    totalWei += gas * gasPrice;
  }

  if (args.includeRotate) {
    const gas = await publicClient.estimateContractGas({
      address: args.delegateAddress,
      abi: arusRebalanceDelegateAbi,
      functionName: "rotateTokenId",
      args: [args.onChainDelegationId, 0n],
      account: relayerAccount,
    });
    totalWei += gas * gasPrice;
  }

  const baseUsd = weiToUsdCreditDebitAmount(totalWei, args.rate.usdPerNative);
  const positive = baseUsd.startsWith("-") ? baseUsd.slice(1) : baseUsd;
  return applyUsdEstimateBuffer(positive, relayerGasEstimateBufferBps());
}

export async function loadNativeUsdRateForChain(db: Db, chainId: number): Promise<NativeUsdRateRow> {
  return getNativeUsdRate(db, chainId);
}

export function receiptsWithHashes(
  entries: { hash: string; receipt: TransactionReceipt }[],
): { hash: string; receipt: GasReceiptLike }[] {
  return entries.map(({ hash, receipt }) => ({
    hash,
    receipt: receiptToGasLike(receipt),
  }));
}

export { sumGasCostWei };
