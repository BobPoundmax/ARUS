export function formatSlotsLabel(used: number, max: number | null): string {
  const safeUsed = Number.isFinite(used) && used >= 0 ? used : 0;
  if (max === null) return `${safeUsed}/∞`;
  return `${safeUsed}/${max}`;
}
