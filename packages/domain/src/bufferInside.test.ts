import { describe, expect, it } from "vitest";
import {
  clampAutoRebalanceBufferSettings,
  computeDistanceInsideToBoundary,
  computeDistanceOutsideRange,
  defaultBufferInsideTicks,
  isPriceInRebalanceBuffer,
  maxBufferInsideTicks,
  shouldTriggerInsideBuffer,
} from "./bufferInside.js";

describe("bufferInside", () => {
  it("computeDistanceInsideToBoundary returns min distance to edge when in range", () => {
    expect(computeDistanceInsideToBoundary({ tickLower: 100, tickUpper: 200, poolTick: 105 })).toBe(5);
    expect(computeDistanceInsideToBoundary({ tickLower: 100, tickUpper: 200, poolTick: 195 })).toBe(5);
    expect(computeDistanceInsideToBoundary({ tickLower: 100, tickUpper: 200, poolTick: 150 })).toBe(50);
  });

  it("computeDistanceInsideToBoundary returns null when outside range", () => {
    expect(computeDistanceInsideToBoundary({ tickLower: 100, tickUpper: 200, poolTick: 90 })).toBeNull();
    expect(computeDistanceInsideToBoundary({ tickLower: 100, tickUpper: 200, poolTick: 210 })).toBeNull();
  });

  it("maxBufferInsideTicks is 10% of range spread", () => {
    expect(maxBufferInsideTicks(300, 300)).toBe(60);
    expect(maxBufferInsideTicks(200, 400)).toBe(60);
    expect(maxBufferInsideTicks(10, 10)).toBe(2);
  });

  it("defaultBufferInsideTicks matches max", () => {
    expect(defaultBufferInsideTicks(300, 300)).toBe(maxBufferInsideTicks(300, 300));
  });

  it("computeDistanceOutsideRange is zero in range and positive outside", () => {
    expect(computeDistanceOutsideRange({ tickLower: 100, tickUpper: 200, poolTick: 150 })).toBe(0);
    expect(computeDistanceOutsideRange({ tickLower: 100, tickUpper: 200, poolTick: 90 })).toBe(10);
    expect(computeDistanceOutsideRange({ tickLower: 100, tickUpper: 200, poolTick: 210 })).toBe(10);
  });

  it("isPriceInRebalanceBuffer mirrors status-dot orange rules", () => {
    const sync = { tickLower: 100, tickUpper: 200, poolTick: 105 };
    expect(isPriceInRebalanceBuffer(sync, 10, true, true)).toBe(true);
    expect(isPriceInRebalanceBuffer(sync, 4, true, true)).toBe(false);
    expect(isPriceInRebalanceBuffer(sync, 10, false, true)).toBe(false);
    expect(isPriceInRebalanceBuffer(sync, 10, true, false)).toBe(false);

    const below = { tickLower: 100, tickUpper: 200, poolTick: 95 };
    expect(isPriceInRebalanceBuffer(below, 10, false, true)).toBe(true);
    expect(isPriceInRebalanceBuffer(below, 4, false, true)).toBe(false);
    expect(isPriceInRebalanceBuffer(below, 10, true, true)).toBe(false);
  });

  it("shouldTriggerInsideBuffer when close to boundary inside range", () => {
    const sync = { tickLower: 100, tickUpper: 200, poolTick: 105 };
    expect(shouldTriggerInsideBuffer(true, 10, sync)).toBe(true);
    expect(shouldTriggerInsideBuffer(true, 4, sync)).toBe(false);
    expect(shouldTriggerInsideBuffer(false, 10, sync)).toBe(false);
    expect(shouldTriggerInsideBuffer(true, 0, sync)).toBe(false);
  });

  it("clampAutoRebalanceBufferSettings caps buffer when inside mode enabled", () => {
    expect(
      clampAutoRebalanceBufferSettings({
        bufferTicks: 100,
        bufferInsideEnabled: true,
        ticksBelowPrice: 60,
        ticksAbovePrice: 60,
      }).bufferTicks,
    ).toBe(12);
    expect(
      clampAutoRebalanceBufferSettings({
        bufferTicks: 5,
        bufferInsideEnabled: true,
        ticksBelowPrice: 60,
        ticksAbovePrice: 60,
      }).bufferTicks,
    ).toBe(5);
    expect(
      clampAutoRebalanceBufferSettings({
        bufferTicks: 100,
        bufferInsideEnabled: false,
        ticksBelowPrice: 60,
        ticksAbovePrice: 60,
      }).bufferTicks,
    ).toBe(100);
  });
});
