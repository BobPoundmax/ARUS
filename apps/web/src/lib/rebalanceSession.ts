const PREFIX = "arus:rebalance:";

type RebalanceSessionEntry = {
  at: number;
  lastMintTxHash?: string;
};

function readEntry(positionId: string): RebalanceSessionEntry | null {
  if (typeof sessionStorage === "undefined") return null;
  const raw = sessionStorage.getItem(`${PREFIX}${positionId}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as RebalanceSessionEntry;
  } catch {
    return null;
  }
}

export function setRebalanceInFlight(positionId: string, lastMintTxHash?: string): void {
  if (typeof sessionStorage === "undefined") return;
  const entry: RebalanceSessionEntry = { at: Date.now() };
  if (lastMintTxHash) entry.lastMintTxHash = lastMintTxHash;
  sessionStorage.setItem(`${PREFIX}${positionId}`, JSON.stringify(entry));
}

export function clearRebalanceInFlight(positionId: string): void {
  if (typeof sessionStorage === "undefined") return;
  sessionStorage.removeItem(`${PREFIX}${positionId}`);
}

export function isRebalanceInFlightForPosition(positionId: string): boolean {
  return readEntry(positionId) !== null;
}

export function isAnyRebalanceInFlight(): boolean {
  if (typeof sessionStorage === "undefined") return false;
  for (let i = 0; i < sessionStorage.length; i += 1) {
    const key = sessionStorage.key(i);
    if (key?.startsWith(PREFIX)) return true;
  }
  return false;
}

export function getRebalanceLastMintHash(positionId: string): string | undefined {
  return readEntry(positionId)?.lastMintTxHash;
}

export function getLastMintHashFromAnyInFlight(): string | undefined {
  if (typeof sessionStorage === "undefined") return undefined;
  for (let i = 0; i < sessionStorage.length; i += 1) {
    const key = sessionStorage.key(i);
    if (!key?.startsWith(PREFIX)) continue;
    const entry = readEntry(key.slice(PREFIX.length));
    if (entry?.lastMintTxHash) return entry.lastMintTxHash;
  }
  return undefined;
}

export function listInFlightRebalancePositionIds(): string[] {
  if (typeof sessionStorage === "undefined") return [];
  const ids: string[] = [];
  for (let i = 0; i < sessionStorage.length; i += 1) {
    const key = sessionStorage.key(i);
    if (key?.startsWith(PREFIX)) ids.push(key.slice(PREFIX.length));
  }
  return ids;
}
