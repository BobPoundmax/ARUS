import { useCallback, useState } from "react";
import type { TokenSymbol } from "@arus/contracts";
import { ChainIcon } from "./ChainIcon";
import { isCuratedTokenSymbol, tokenIconUrl } from "../lib/chainTokenIcons";

type Props = {
  chainId: number;
  symbol: TokenSymbol | string | null;
  /** Overrides curated `/icons/tokens/{SYMBOL}.svg` (e.g. billing coin icon from API). */
  tokenSrc?: string | null;
  size?: number;
  className?: string;
  /** When true, the small chain badge is omitted (e.g. network-only row). */
  hideChainBadge?: boolean;
  title?: string;
};

export function TokenWithChainBadge({
  chainId,
  symbol,
  tokenSrc,
  size = 28,
  className,
  hideChainBadge,
  title,
}: Props) {
  const [failed, setFailed] = useState(false);
  const sym = symbol ? String(symbol).toUpperCase() : "";
  const curated = tokenSrc?.trim() || (isCuratedTokenSymbol(sym) ? tokenIconUrl(sym as TokenSymbol) : null);
  const src = curated && !failed ? curated : null;
  const letter = sym ? sym.slice(0, 1) : "?";
  const badge = Math.round(size * 0.48);
  const label = title ?? (sym ? `${sym} · ${chainId}` : `Chain ${chainId}`);

  const onError = useCallback(() => {
    setFailed(true);
  }, []);

  return (
    <span
      className={`token-with-chain-badge ${className ?? ""}`.trim()}
      style={{ width: size, height: size }}
      title={label}
    >
      {src ? (
        <img
          className="token-with-chain-badge__token"
          src={src}
          width={size}
          height={size}
          alt=""
          loading="lazy"
          decoding="async"
          onError={onError}
        />
      ) : (
        <span
          className="token-with-chain-badge__token token-with-chain-badge__token--placeholder"
          style={{ width: size, height: size, fontSize: Math.max(10, size * 0.38) }}
          aria-hidden
        >
          {letter}
        </span>
      )}
      {!hideChainBadge ? (
        <span className="token-with-chain-badge__network" aria-hidden>
          <ChainIcon chainId={chainId} size={badge} />
        </span>
      ) : null}
    </span>
  );
}
