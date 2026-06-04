/** Optional debug logging hook (no-op in production). */
export function debugSessionLog(
  _location: string,
  _message: string,
  _data: Record<string, unknown>,
  _hypothesisId: string,
): void {
  /* no-op */
}
