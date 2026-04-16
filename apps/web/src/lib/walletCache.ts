type CachedPkWallet = {
  mode: "pk";
  executorAddress: string;
  cachedAt: number;
};

const PK_WALLET_CACHE_KEY = "arus:pk-wallet-cache";

export function readCachedPkWallet():
  | {
      mode: "pk";
      executorAddress: string;
    }
  | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PK_WALLET_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedPkWallet | null;
    if (!parsed || parsed.mode !== "pk" || typeof parsed.executorAddress !== "string") return null;
    if (!parsed.executorAddress) return null;
    return { mode: "pk", executorAddress: parsed.executorAddress };
  } catch {
    return null;
  }
}

export function writeCachedPkWallet(
  wallet:
    | {
        mode: "pk";
        executorAddress: string;
      }
    | null,
): void {
  if (typeof window === "undefined") return;
  try {
    if (!wallet) {
      window.localStorage.removeItem(PK_WALLET_CACHE_KEY);
      return;
    }
    const value: CachedPkWallet = {
      mode: "pk",
      executorAddress: wallet.executorAddress,
      cachedAt: Date.now(),
    };
    window.localStorage.setItem(PK_WALLET_CACHE_KEY, JSON.stringify(value));
  } catch {
    // ignore cache write errors (private mode / storage quota)
  }
}
