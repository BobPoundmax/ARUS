export type BillingCoinOption = { code: string; label: string };
export type BillingNetworkOption = { id: string; chainId: number; label: string; coins: BillingCoinOption[] };
export type CurrencyOptionsResponse = {
  networks: BillingNetworkOption[];
  defaultNetworkId: string | null;
  defaultPayCurrency: string | null;
  minTopUpUsd?: number;
  maxTopUpUsd?: number;
};

/** Prefer USDC, then USDT, else first coin (NOWPayments `pay_currency` codes). */
export function pickDefaultPayCurrency(coins: BillingCoinOption[]): string {
  if (coins.length === 0) return "";
  const lc = (c: BillingCoinOption) => c.code.toLowerCase();
  const usdc = coins.find((c) => lc(c).includes("usdc"));
  if (usdc) return usdc.code;
  const usdt = coins.find((c) => lc(c).includes("usdt"));
  if (usdt) return usdt.code;
  return coins[0]!.code;
}

export function resolveInitialBillingSelection(
  data: CurrencyOptionsResponse,
  uiChainId: number,
): { networkId: string; payCurrency: string } {
  const preferredNet = data.networks.find((n) => n.id === String(uiChainId) && n.coins.length > 0);
  if (preferredNet) {
    const defLc = data.defaultPayCurrency?.trim().toLowerCase() ?? "";
    const onPreferred =
      defLc && preferredNet.coins.some((c) => c.code.toLowerCase() === defLc)
        ? preferredNet.coins.find((c) => c.code.toLowerCase() === defLc)!.code
        : "";
    return {
      networkId: preferredNet.id,
      payCurrency: onPreferred || pickDefaultPayCurrency(preferredNet.coins),
    };
  }

  let fallbackNet: BillingNetworkOption | undefined;
  if (data.defaultNetworkId) {
    const byDefault = data.networks.find((n) => n.id === data.defaultNetworkId);
    if (byDefault && byDefault.coins.length > 0) fallbackNet = byDefault;
  }
  if (!fallbackNet) {
    fallbackNet = data.networks.find((n) => n.coins.length > 0);
  }

  if (!fallbackNet) {
    return { networkId: data.networks[0]?.id ?? "", payCurrency: "" };
  }

  const defLc = data.defaultPayCurrency?.trim().toLowerCase() ?? "";
  const onNet =
    defLc && fallbackNet.coins.some((c) => c.code.toLowerCase() === defLc)
      ? fallbackNet.coins.find((c) => c.code.toLowerCase() === defLc)!.code
      : "";
  return {
    networkId: fallbackNet.id,
    payCurrency: onNet || pickDefaultPayCurrency(fallbackNet.coins),
  };
}
