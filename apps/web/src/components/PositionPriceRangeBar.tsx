import {
  computeRangeBarBufferLayout,
  invertPriceDisplay,
  isPriceInRebalanceBuffer,
  priceDisplayAtSqrtPriceX96,
  priceDisplayAtTick,
  priceMarkerPercent,
  type PriceDisplay,
  type RangeBarBufferLayout,
  type RangeBarZoneSegment,
} from "@arus/domain";
import { useMemo, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { formatPriceAmountString } from "../lib/positionPriceFormat";

export type PositionPriceRangeBarProps = {
  tickLower: number;
  tickUpper: number;
  sqrtPriceX96: bigint | null;
  decimals0: number;
  decimals1: number;
  symbol0: string;
  symbol1: string;
  language: string;
  quoteInverted: boolean;
  onToggleQuoteInverted: () => void;
  autoRebalanceEnabled?: boolean;
  bufferTicks?: number | null;
  bufferInsideEnabled?: boolean;
  poolTick?: number | null;
};

function applyInvert(display: PriceDisplay | null, inverted: boolean): PriceDisplay | null {
  if (!display) return null;
  if (!inverted) return display;
  return invertPriceDisplay(display);
}

type PriceColumnProps = {
  display: PriceDisplay | null;
  label: string;
  align: "left" | "center" | "right";
  language: string;
  unavailableLabel: string;
};

function PriceColumn({ display, label, align, language, unavailableLabel }: PriceColumnProps) {
  const { t } = useTranslation();
  const alignClass =
    align === "left"
      ? "position-price-range-col--left"
      : align === "right"
        ? "position-price-range-col--right"
        : "position-price-range-col--center";

  return (
    <div className={`position-price-range-col ${alignClass}`}>
      <span className="position-price-range-amount">
        {display
          ? formatPriceAmountString(display.valueStr, language)
          : unavailableLabel}
      </span>
      {display ? (
        <span className="position-price-range-pair muted">
          {t("positions.list.priceQuotePair", {
            quote: display.quoteSymbol,
            base: display.baseSymbol,
          })}
        </span>
      ) : null}
      <span className="position-price-range-caption muted">{label}</span>
    </div>
  );
}

function zoneStyle(segment: RangeBarZoneSegment): CSSProperties {
  return {
    left: `${segment.left}%`,
    width: `${segment.width}%`,
  };
}

type BufferZoneProps = {
  segment: RangeBarZoneSegment;
  kind: "inside" | "outside";
};

function BufferZone({ segment, kind }: BufferZoneProps) {
  if (segment.width <= 0) return null;
  return (
    <span
      className={`position-price-range-zone ${kind}`}
      style={zoneStyle(segment)}
      aria-hidden
    />
  );
}

type BufferLayoutTrackProps = {
  layout: RangeBarBufferLayout;
  showMarker: boolean;
  markerPosition: number;
  markerOutOfRange: boolean;
  markerInBuffer: boolean;
};

function BufferLayoutTrack({
  layout,
  showMarker,
  markerPosition,
  markerOutOfRange,
  markerInBuffer,
}: BufferLayoutTrackProps) {
  return (
    <div className="position-price-range-track position-price-range-track--buffered">
      <BufferZone segment={layout.outsideLeft} kind="outside" />
      <BufferZone segment={layout.insideLeft} kind="inside" />
      <BufferZone segment={layout.insideRight} kind="inside" />
      <BufferZone segment={layout.outsideRight} kind="outside" />
      {layout.coreWidth > 0 ? (
        <span
          className="position-price-range-core"
          style={{
            left: `${layout.coreLeft}%`,
            width: `${layout.coreWidth}%`,
          }}
          aria-hidden
        />
      ) : null}
      {layout.boundaryMarksPct.map((pct, index) => (
        <span
          key={index}
          className="position-price-range-boundary-mark"
          style={{ left: `${pct}%` }}
          aria-hidden
        />
      ))}
      {showMarker ? (
        <span
          className={[
            "position-price-range-marker",
            markerInBuffer ? "in-buffer" : null,
            markerOutOfRange && !markerInBuffer ? "out-of-range" : null,
          ]
            .filter(Boolean)
            .join(" ")}
          style={{ left: `${markerPosition}%` }}
        />
      ) : null}
    </div>
  );
}

export function PositionPriceRangeBar({
  tickLower,
  tickUpper,
  sqrtPriceX96,
  decimals0,
  decimals1,
  symbol0,
  symbol1,
  language,
  quoteInverted,
  onToggleQuoteInverted,
  autoRebalanceEnabled = false,
  bufferTicks = null,
  bufferInsideEnabled = false,
  poolTick = null,
}: PositionPriceRangeBarProps) {
  const { t } = useTranslation();
  const unavailableLabel = t("positions.list.rangePriceUnavailable");

  const resolvedBufferTicks =
    typeof bufferTicks === "number" && Number.isFinite(bufferTicks)
      ? Math.trunc(bufferTicks)
      : 0;
  const showBufferZones = autoRebalanceEnabled && resolvedBufferTicks > 0;

  const { priceLo, priceHi, priceCurrent, marker, bufferLayout, markerInBuffer } = useMemo(() => {
    const lo = priceDisplayAtTick(tickLower, decimals0, decimals1, symbol0, symbol1);
    const hi = priceDisplayAtTick(tickUpper, decimals0, decimals1, symbol0, symbol1);
    const current =
      sqrtPriceX96 !== null && sqrtPriceX96 > 0n
        ? priceDisplayAtSqrtPriceX96(sqrtPriceX96, decimals0, decimals1, symbol0, symbol1)
        : null;

    const loD = applyInvert(lo, quoteInverted);
    const hiD = applyInvert(hi, quoteInverted);
    const curD = applyInvert(current, quoteInverted);

    const layout = showBufferZones
      ? computeRangeBarBufferLayout({
          tickLower,
          tickUpper,
          bufferTicks: resolvedBufferTicks,
          decimals0,
          decimals1,
          symbol0,
          symbol1,
          quoteInverted,
        })
      : null;

    const markerResult =
      layout && curD
        ? priceMarkerPercent(layout.scalePriceLo, layout.scalePriceHi, curD)
        : loD && hiD && curD
          ? priceMarkerPercent(loD, hiD, curD)
          : null;

    const inBuffer =
      showBufferZones &&
      poolTick !== null &&
      poolTick !== undefined &&
      isPriceInRebalanceBuffer(
        { tickLower, tickUpper, poolTick },
        resolvedBufferTicks,
        bufferInsideEnabled,
        autoRebalanceEnabled,
      );

    return {
      priceLo: loD,
      priceHi: hiD,
      priceCurrent: curD,
      marker: markerResult,
      bufferLayout: layout,
      markerInBuffer: inBuffer,
    };
  }, [
    tickLower,
    tickUpper,
    sqrtPriceX96,
    decimals0,
    decimals1,
    symbol0,
    symbol1,
    quoteInverted,
    showBufferZones,
    resolvedBufferTicks,
    poolTick,
    bufferInsideEnabled,
    autoRebalanceEnabled,
  ]);

  if (!priceLo || !priceHi) return null;

  const showMarker = marker !== null && priceCurrent !== null;
  const markerPosition = marker?.position ?? 50;
  const markerOutOfRange = marker?.outOfRange ?? false;

  return (
    <div className="position-price-range">
      <div
        className="position-price-range-track-wrap"
        role={showMarker ? "meter" : undefined}
        aria-valuemin={showMarker ? 0 : undefined}
        aria-valuemax={showMarker ? 100 : undefined}
        aria-valuenow={showMarker ? markerPosition : undefined}
        aria-label={showMarker ? t("positions.list.rangeCurrent") : undefined}
      >
        {bufferLayout ? (
          <BufferLayoutTrack
            layout={bufferLayout}
            showMarker={showMarker}
            markerPosition={markerPosition}
            markerOutOfRange={markerOutOfRange}
            markerInBuffer={markerInBuffer}
          />
        ) : (
          <div className="position-price-range-track">
            {showMarker ? (
              <span
                className={
                  markerOutOfRange
                    ? "position-price-range-marker out-of-range"
                    : "position-price-range-marker"
                }
                style={{ left: `${markerPosition}%` }}
              />
            ) : null}
          </div>
        )}
      </div>

      <div className="position-price-range-labels">
        <PriceColumn
          display={priceLo}
          label={t("positions.list.rangeMin")}
          align="left"
          language={language}
          unavailableLabel={unavailableLabel}
        />
        <PriceColumn
          display={priceCurrent}
          label={t("positions.list.rangeCurrent")}
          align="center"
          language={language}
          unavailableLabel={unavailableLabel}
        />
        <PriceColumn
          display={priceHi}
          label={t("positions.list.rangeMax")}
          align="right"
          language={language}
          unavailableLabel={unavailableLabel}
        />
      </div>

      <div className="position-price-range-flip">
        <button type="button" onClick={onToggleQuoteInverted}>
          {t("positions.new.flipPriceQuote")}
        </button>
      </div>
    </div>
  );
}
