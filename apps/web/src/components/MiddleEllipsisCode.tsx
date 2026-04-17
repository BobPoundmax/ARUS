import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** Fits `full` in `maxWidth` using canvas `measure`; if needed, inserts `...` in the middle. */
export function fitTextMiddleEllipsis(
  full: string,
  maxWidth: number,
  measure: (s: string) => number,
): string {
  if (maxWidth <= 0) return "...";
  if (measure(full) <= maxWidth) return full;

  const ell = "...";
  const ellW = measure(ell);
  if (maxWidth <= ellW) return ell;

  let head = Math.min(8, full.length);
  let tail = Math.min(8, full.length);

  const build = (h: number, t: number) => full.slice(0, h) + ell + full.slice(full.length - t);

  while (head + tail + ell.length > full.length) {
    if (head > 2) head--;
    else if (tail > 2) tail--;
    else break;
  }

  while (head >= 2 && tail >= 2) {
    const cand = build(head, tail);
    if (measure(cand) <= maxWidth) return cand;
    if (head > tail) head--;
    else tail--;
  }
  let h = 2;
  let t = 2;
  while (h >= 1 && t >= 1) {
    const cand = build(h, t);
    if (measure(cand) <= maxWidth) return cand;
    if (h > t) h--;
    else t--;
  }
  return ell;
}

type Props = {
  text: string;
  className?: string;
};

/**
 * Single-line address (or any string): full text when it fits; otherwise middle ellipsis.
 * Uses the same font as the wrapper for width measurement.
 */
export function MiddleEllipsisCode({ text, className }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLElement>(null);
  const [display, setDisplay] = useState(text);

  const recalc = useCallback(() => {
    const wrap = wrapRef.current;
    const codeEl = codeRef.current;
    if (!wrap || !codeEl) return;
    const width = wrap.getBoundingClientRect().width;
    const font = getComputedStyle(codeEl).font;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setDisplay(text.length > 14 ? `${text.slice(0, 6)}...${text.slice(-4)}` : text);
      return;
    }
    ctx.font = font;
    const measure = (s: string) => ctx.measureText(s).width;
    setDisplay(fitTextMiddleEllipsis(text, width, measure));
  }, [text]);

  useLayoutEffect(() => {
    recalc();
  }, [recalc]);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => recalc());
    ro.observe(el);
    return () => ro.disconnect();
  }, [recalc]);

  return (
    <div
      ref={wrapRef}
      className={className}
      style={{ minWidth: 0, width: "100%", overflow: "hidden" }}
      title={text}
    >
      <code ref={codeRef} style={{ whiteSpace: "nowrap", display: "block" }}>
        {display}
      </code>
    </div>
  );
}
