import type { MintActivity, MintPipelineStep } from "./activityTypes";

const PREFIX = "arus:mint-activity:";

type MintSessionEntry = {
  id: string;
  chainId: number;
  step: MintPipelineStep;
  labelA: string;
  labelB: string;
  startedAt: number;
  hasSwap: boolean;
  lastMintTxHash?: string;
  positionId?: string;
  error?: string;
};

function readRaw(id: string): MintSessionEntry | null {
  if (typeof sessionStorage === "undefined") return null;
  const raw = sessionStorage.getItem(`${PREFIX}${id}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as MintSessionEntry;
  } catch {
    return null;
  }
}

export function writeMintActivitySession(activity: MintActivity): void {
  if (typeof sessionStorage === "undefined") return;
  const entry: MintSessionEntry = {
    id: activity.id,
    chainId: activity.chainId,
    step: activity.step,
    labelA: activity.labelA,
    labelB: activity.labelB,
    startedAt: activity.startedAt,
    hasSwap: activity.hasSwap,
    lastMintTxHash: activity.lastMintTxHash,
    positionId: activity.positionId,
    error: activity.error,
  };
  sessionStorage.setItem(`${PREFIX}${activity.id}`, JSON.stringify(entry));
}

export function clearMintActivitySession(id: string): void {
  if (typeof sessionStorage === "undefined") return;
  sessionStorage.removeItem(`${PREFIX}${id}`);
}

export function listInFlightMintActivities(): MintSessionEntry[] {
  if (typeof sessionStorage === "undefined") return [];
  const entries: MintSessionEntry[] = [];
  for (let i = 0; i < sessionStorage.length; i += 1) {
    const key = sessionStorage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const entry = readRaw(key.slice(PREFIX.length));
    if (!entry) continue;
    if (entry.step === "done" || entry.step === "error") continue;
    entries.push(entry);
  }
  return entries.sort((a, b) => b.startedAt - a.startedAt);
}

export function isAnyMintInFlight(): boolean {
  return listInFlightMintActivities().length > 0;
}

export function isMintInFlightForChain(chainId: number): boolean {
  return listInFlightMintActivities().some((e) => e.chainId === chainId);
}

export function sessionEntryToActivity(entry: MintSessionEntry): MintActivity {
  return {
    id: entry.id,
    chainId: entry.chainId,
    step: entry.step,
    labelA: entry.labelA,
    labelB: entry.labelB,
    startedAt: entry.startedAt,
    hasSwap: entry.hasSwap,
    lastMintTxHash: entry.lastMintTxHash,
    positionId: entry.positionId,
    error: entry.error,
  };
}
