import { useCallback, useEffect, useState } from "react";
import { apiFetch, ME_SYNCED_EVENT, SESSION_READY_EVENT } from "../lib/api";

export type WalletMode = "wc" | "pk" | null;

export function useWcAutoRebalanceFeatures() {
  const [walletMode, setWalletMode] = useState<WalletMode>(null);
  const [wcAutoRebalanceChainIds, setWcAutoRebalanceChainIds] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch("/me");
      if (!res.ok) {
        setWalletMode(null);
        setWcAutoRebalanceChainIds([]);
        return;
      }
      const data = (await res.json()) as {
        wallet?: { mode: string } | null;
        features?: { wcAutoRebalanceChainIds?: number[] };
      };
      const mode = data.wallet?.mode;
      setWalletMode(mode === "wc" || mode === "pk" ? mode : null);
      const ids = data.features?.wcAutoRebalanceChainIds;
      setWcAutoRebalanceChainIds(Array.isArray(ids) ? ids : []);
    } catch {
      setWalletMode(null);
      setWcAutoRebalanceChainIds([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const handler = () => {
      void refresh();
    };
    window.addEventListener(SESSION_READY_EVENT, handler);
    window.addEventListener(ME_SYNCED_EVENT, handler);
    return () => {
      window.removeEventListener(SESSION_READY_EVENT, handler);
      window.removeEventListener(ME_SYNCED_EVENT, handler);
    };
  }, [refresh]);

  const isWcAutoRebalanceAvailable = useCallback(
    (chainId: number) => wcAutoRebalanceChainIds.includes(chainId),
    [wcAutoRebalanceChainIds],
  );

  return {
    walletMode,
    wcAutoRebalanceChainIds,
    isWcAutoRebalanceAvailable,
    loading,
    refresh,
  };
}
