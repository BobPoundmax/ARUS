import { EthereumProvider } from "@walletconnect/ethereum-provider";

export type WcTxCall = {
  chainId: number;
  to: string;
  data: string;
  value: string; // decimal string from API
};

type WcProvider = Awaited<ReturnType<typeof EthereumProvider.init>>;

function toHexQuantity(value: string): `0x${string}` {
  const v = BigInt(value);
  return `0x${v.toString(16)}`;
}

function getProjectId(): string {
  const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID;
  if (!projectId) throw new Error("Missing VITE_WALLETCONNECT_PROJECT_ID");
  return projectId;
}

export async function initWcProvider(chainId: number): Promise<WcProvider> {
  const chainList = [chainId] as [number, ...number[]];
  const provider = await EthereumProvider.init({
    projectId: getProjectId(),
    // walletconnect v2 expects chain ids; older docs show `chains`, newer show optionalChains.
    // We keep it simple for MVP and rely on provider compatibility.
    chains: chainList as unknown as number[],
    optionalChains: chainList,
    showQrModal: true,
  });
  await provider.enable();
  return provider;
}

export async function getWcFirstAccount(provider: WcProvider): Promise<string> {
  const accounts = (await provider.request({ method: "eth_accounts" })) as string[];
  if (!accounts || accounts.length === 0) throw new Error("walletconnect_no_accounts");
  return accounts[0];
}

export async function requestWcSessionJson(provider: WcProvider): Promise<string> {
  // Server stores the session blob for future use; current MVP doesn’t read it back for signing.
  const session = (provider as unknown as { session?: unknown }).session;
  if (session) return JSON.stringify(session);
  // Fallback: minimal session-ish info (best-effort).
  const fallback = {
    topic: (provider as unknown as { topic?: string }).topic,
    pairingTopic: (provider as unknown as { pairingTopic?: string }).pairingTopic,
  };
  return JSON.stringify(fallback);
}

export async function sendWcTransactionWithProvider(
  provider: WcProvider,
  call: WcTxCall,
): Promise<string> {
  const from = await getWcFirstAccount(provider);
  const tx = {
    from,
    to: call.to,
    data: call.data,
    value: toHexQuantity(call.value),
  };
  const txHash = (await provider.request({
    method: "eth_sendTransaction",
    params: [tx],
  })) as string;
  return txHash;
}

export async function sendWcTransaction(call: WcTxCall): Promise<string> {
  const provider = await initWcProvider(call.chainId);
  return sendWcTransactionWithProvider(provider, call);
}

export async function sendWcTransactionBatch(calls: WcTxCall[]): Promise<string[]> {
  if (calls.length === 0) return [];
  const provider = await initWcProvider(calls[0]!.chainId);
  const hashes: string[] = [];
  for (const call of calls) {
    hashes.push(await sendWcTransactionWithProvider(provider, call));
  }
  return hashes;
}

type WcTxReceipt = { status?: string };

/** Poll until the tx is mined (WalletConnect has no built-in receipt waiter). */
export async function waitForWcTransactionReceipt(
  provider: WcProvider,
  txHash: string,
  options?: { timeoutMs?: number; intervalMs?: number },
): Promise<void> {
  const timeoutMs = options?.timeoutMs ?? 600_000;
  const intervalMs = options?.intervalMs ?? 2_000;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const receipt = (await provider.request({
      method: "eth_getTransactionReceipt",
      params: [txHash],
    })) as WcTxReceipt | null;
    if (receipt) {
      if (receipt.status === "0x0") throw new Error(`chain_tx_reverted:${txHash}`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`tx_receipt_timeout:${txHash}`);
}

export async function sendWcTransactionBatchAndWait(calls: WcTxCall[]): Promise<string[]> {
  if (calls.length === 0) return [];
  const provider = await initWcProvider(calls[0]!.chainId);
  const hashes: string[] = [];
  for (const call of calls) {
    const txHash = await sendWcTransactionWithProvider(provider, call);
    await waitForWcTransactionReceipt(provider, txHash);
    hashes.push(txHash);
  }
  return hashes;
}

