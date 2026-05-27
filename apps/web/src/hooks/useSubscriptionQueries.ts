import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { apiFetch, ME_SYNCED_EVENT, readApiErrorBody, SESSION_READY_EVENT, waitUntilMeAuthorized } from "../lib/api";

export const subscriptionQueryKeys = {
  subscription: ["billing", "subscription"] as const,
};

export type SubscriptionTier = "free" | "club" | "unlimited";

export type SubscriptionPlanCatalogEntry = {
  tier: SubscriptionTier;
  feeBps: string;
  feePercent: string;
  maxSlots: number | null;
  priceUsd: string | null;
  periodDays: number;
};

export type SubscriptionState = {
  tier: SubscriptionTier;
  storedTier: SubscriptionTier;
  expiresAt: string | null;
  autoRenew: boolean;
  renewalTier: SubscriptionTier | null;
  scheduledChange: boolean;
  feeBps: string;
  feePercent: string;
  maxSlots: number | null;
  slotsUsed: number;
  isActivePaid: boolean;
  plans: SubscriptionPlanCatalogEntry[];
};

async function authorizedFetch(path: string, init?: RequestInit): Promise<Response> {
  let res = await apiFetch(path, init);
  if (res.status === 401) {
    if (!(await waitUntilMeAuthorized(22_000))) {
      throw new Error("session_wait_timeout");
    }
    res = await apiFetch(path, init);
  }
  return res;
}

export async function fetchSubscription(): Promise<SubscriptionState> {
  const res = await authorizedFetch("/billing/subscription");
  if (!res.ok) {
    throw new Error(await readApiErrorBody(res));
  }
  return (await res.json()) as SubscriptionState;
}

export function useSubscription(enabled = true) {
  const { refetch, ...query } = useQuery({
    queryKey: subscriptionQueryKeys.subscription,
    queryFn: fetchSubscription,
    staleTime: 60_000,
    enabled,
  });

  useEffect(() => {
    if (!enabled) return;
    const onSync = () => {
      void refetch();
    };
    window.addEventListener(ME_SYNCED_EVENT, onSync);
    window.addEventListener(SESSION_READY_EVENT, onSync);
    return () => {
      window.removeEventListener(ME_SYNCED_EVENT, onSync);
      window.removeEventListener(SESSION_READY_EVENT, onSync);
    };
  }, [enabled, refetch]);

  return { refetch, ...query };
}

export function usePurchaseSubscription() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (tier: "club" | "unlimited") => {
      const res = await authorizedFetch("/billing/subscription/purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tier }),
      });
      if (!res.ok) {
        throw new Error(await readApiErrorBody(res));
      }
      return (await res.json()) as SubscriptionState;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(subscriptionQueryKeys.subscription, data);
    },
  });
}

export function useSetSubscriptionAutoRenew() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (autoRenew: boolean) => {
      const res = await authorizedFetch("/billing/subscription", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ autoRenew }),
      });
      if (!res.ok) {
        throw new Error(await readApiErrorBody(res));
      }
      return (await res.json()) as SubscriptionState;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(subscriptionQueryKeys.subscription, data);
    },
  });
}

export function useScheduleSubscriptionDowngrade() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (tier: "club" | "free") => {
      const res = await authorizedFetch("/billing/subscription/schedule", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tier }),
      });
      if (!res.ok) {
        throw new Error(await readApiErrorBody(res));
      }
      return (await res.json()) as SubscriptionState;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(subscriptionQueryKeys.subscription, data);
    },
  });
}

export function useClearSubscriptionSchedule() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await authorizedFetch("/billing/subscription/schedule", {
        method: "DELETE",
      });
      if (!res.ok) {
        throw new Error(await readApiErrorBody(res));
      }
      return (await res.json()) as SubscriptionState;
    },
    onSuccess: (data) => {
      queryClient.setQueryData(subscriptionQueryKeys.subscription, data);
    },
  });
}

export function tierRank(tier: SubscriptionTier): number {
  switch (tier) {
    case "free":
      return 0;
    case "club":
      return 1;
    case "unlimited":
      return 2;
  }
}
