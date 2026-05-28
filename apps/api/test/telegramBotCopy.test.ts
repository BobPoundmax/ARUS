import test from "node:test";
import assert from "node:assert/strict";
import { rebalanceSuccessMessage } from "../src/lib/telegramBotCopy.js";
import {
  chainDisplayName,
  extractLastClosedSegment,
  formatClosedSegmentBlock,
  type ClosedSegmentDisplay,
} from "../src/lib/telegramRebalanceDisplay.js";
import { initialChain } from "@arus/domain";
import { serializeChain } from "../src/services/positionPerformanceService.js";

const mockClosedSegment: ClosedSegmentDisplay = {
  nftTokenId: "5180587",
  startedAt: "2026-05-23T12:00:00.000Z",
  endedAt: "2026-05-27T12:00:00.000Z",
  startUsd: { num: 11244n, den: 100n },
  endUsd: { num: 10856n, den: 100n },
  feesEarnedUsd: { num: 234n, den: 100n },
  valueChangePctAtClose: -3.4,
  feeApr: 200,
};

test("chainDisplayName resolves registry name", () => {
  assert.equal(chainDisplayName(8453), "Base (8453)");
  assert.equal(chainDisplayName(99999), "Chain 99999");
});

test("extractLastClosedSegment picks latest ended segment", () => {
  const startUsd = { num: 100n, den: 1n };
  const chain = initialChain("5180587", startUsd, "2026-05-23T00:00:00.000Z");
  const segments = [
    {
      ...chain.segments[0]!,
      endedAt: "2026-05-27T12:00:00.000Z",
      endUsd: { num: 10856n, den: 100n },
      feesEarnedUsd: { num: 234n, den: 100n },
      valueChangePctAtClose: -3.4,
      feeApr: 200,
      closeReason: "rebalance" as const,
    },
    {
      nftTokenId: "5201053",
      startedAt: "2026-05-27T12:00:00.000Z",
      endedAt: null,
      startUsd: { num: 10856n, den: 100n },
      endUsd: null,
      feesEarnedUsd: null,
      ilPctAtClose: null,
      valueChangePctAtClose: null,
      closeSyncSnapshot: null,
      feeReturnPct: null,
      feeApr: null,
      closeReason: null,
    },
  ];
  const automation = {
    positionChain: serializeChain({ ...chain, segments }),
  };
  const seg = extractLastClosedSegment(automation);
  assert.ok(seg);
  assert.equal(seg!.nftTokenId, "5180587");
  assert.equal(seg!.feeApr, 200);
});

test("extractLastClosedSegment returns null without closed segments", () => {
  const startUsd = { num: 100n, den: 1n };
  const chain = initialChain("100", startUsd, "2026-05-23T00:00:00.000Z");
  assert.equal(extractLastClosedSegment({ positionChain: serializeChain(chain) }), null);
  assert.equal(extractLastClosedSegment(null), null);
});

test("rebalanceSuccessMessage EN with chain name and closed segment", () => {
  const tx = "0x7d44003cb4d6ce045694077d00502bfb2001a27681c56e542adc088b486a02bc";
  const msg = rebalanceSuccessMessage("en", {
    label: "#5201053",
    chainId: 8453,
    nftTokenId: "5201053",
    txHash: tx,
    closedSegment: mockClosedSegment,
  });
  assert.match(msg, /Auto-rebalance completed successfully/);
  assert.match(msg, /Chain: Base \(8453\)/);
  assert.match(msg, /NFT: 5201053/);
  assert.match(msg, new RegExp(`Tx: ${tx}`));
  assert.match(msg, /Closed segment #5180587/);
  assert.match(msg, /Start value: \$112\.44 · End value: \$108\.56/);
  assert.match(msg, /Value change: -3\.4% · Fees: \$2\.34 · ARP 200%/);
});

test("rebalanceSuccessMessage RU with chain name and closed segment", () => {
  const msg = rebalanceSuccessMessage("ru", {
    label: "#5201053",
    chainId: 8453,
    nftTokenId: "5201053",
    closedSegment: mockClosedSegment,
  });
  assert.match(msg, /Авторебаланс выполнен успешно/);
  assert.match(msg, /Сеть: Base \(8453\)/);
  assert.match(msg, /Закрытый сегмент #5180587/);
  assert.match(msg, /Изменение: -3\.4% · Комиссии: \$2\.34 · ARP 200%/);
});

test("rebalanceSuccessMessage without closed segment omits metrics block", () => {
  const msg = rebalanceSuccessMessage("en", {
    label: "#5201053",
    chainId: 8453,
    nftTokenId: "5201053",
  });
  assert.match(msg, /Chain: Base \(8453\)/);
  assert.doesNotMatch(msg, /Closed segment/);
});

test("formatClosedSegmentBlock uses em dash for missing values", () => {
  const block = formatClosedSegmentBlock("en", {
    nftTokenId: "1",
    startedAt: "2026-05-23T00:00:00.000Z",
    endedAt: "2026-05-27T00:00:00.000Z",
    startUsd: null,
    endUsd: null,
    feesEarnedUsd: null,
    valueChangePctAtClose: null,
    feeApr: null,
  });
  assert.match(block, /Start value: — · End value: —/);
  assert.match(block, /ARP —/);
});
