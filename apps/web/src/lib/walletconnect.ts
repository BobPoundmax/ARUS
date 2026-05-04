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

export async function sendWcTransaction(call: WcTxCall): Promise<string> {
  const provider = await initWcProvider(call.chainId);
  const from = await getWcFirstAccount(provider);

  const tx = {
    from,
    to: call.to,
    data: call.data,
    value: toHexQuantity(call.value),
  };

  // #region agent log
  if (call.data?.startsWith("0x0c49ccbe") && call.data.length >= 138) {
    const liqWord = call.data.slice(74, 138);
    const liquidityArg = BigInt(`0x${liqWord}`);
    fetch("http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "d7026f" },
      body: JSON.stringify({
        sessionId: "d7026f",
        runId: "pre-fix",
        hypothesisId: "H2_zero_decrease",
        location: "walletconnect.ts:sendWcTransaction",
        message: "WC sending decreaseLiquidity",
        data: {
          to: call.to,
          chainId: call.chainId,
          liquidityArg: liquidityArg.toString(),
          isZeroLiquidity: liquidityArg === 0n,
        },
        timestamp: Date.now(),
      }),
    }).catch(() => {});
  }
  // #endregion

  // WalletConnect provider proxies to the connected wallet.
  const txHash = (await provider.request({
    method: "eth_sendTransaction",
    params: [tx],
  })) as string;

  return txHash;
}

