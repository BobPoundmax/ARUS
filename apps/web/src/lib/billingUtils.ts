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
  const netId = data.defaultNetworkId ?? data.networks[0]?.id ?? "";
  const netForId = data.networks.find((n) => n.id === netId);
  const defLc = data.defaultPayCurrency?.trim().toLowerCase() ?? "";
  const onNet =
    defLc && netForId?.coins.some((c) => c.code.toLowerCase() === defLc)
      ? netForId.coins.find((c) => c.code.toLowerCase() === defLc)!.code
      : "";
  return {
    networkId: netId,
    payCurrency: onNet || (netForId ? pickDefaultPayCurrency(netForId.coins) : ""),
  };
}
