import { useCallback, useState } from "react";
import { CHAIN_REGISTRY } from "@arus/contracts";
import { chainIconUrl } from "../lib/chainTokenIcons";

type Props = {
  chainId: number;
  size?: number;
  className?: string;
  title?: string;
};

export function ChainIcon({ chainId, size = 20, className, title }: Props) {
  const [failed, setFailed] = useState(false);
  const src = chainIconUrl(chainId);
  const meta = CHAIN_REGISTRY[String(chainId)];
  const letter = (meta?.name ?? "?").slice(0, 1).toUpperCase();
  const label = title ?? meta?.name ?? `Chain ${chainId}`;

  const onError = useCallback(() => {
    setFailed(true);
  }, []);

  if (!src || failed) {
    return (
      <span
        className={`chain-icon chain-icon--placeholder ${className ?? ""}`.trim()}
        style={{ width: size, height: size, fontSize: Math.max(10, size * 0.45) }}
        title={label}
        aria-hidden
      >
        {letter}
      </span>
    );
  }

  return (
    <img
      className={`chain-icon ${className ?? ""}`.trim()}
      src={src}
      width={size}
      height={size}
      alt=""
      title={label}
      loading="lazy"
      decoding="async"
      onError={onError}
    />
  );
}
