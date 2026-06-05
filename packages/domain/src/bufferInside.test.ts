import { describe, expect, it } from "vitest";
import {
  clampAutoRebalanceBufferSettings,
  computeDistanceInsideToBoundary,
  defaultBufferInsideTicks,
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
