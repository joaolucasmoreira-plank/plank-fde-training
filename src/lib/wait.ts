// Free of server-only imports, so the browser can say how long to wait too.

/** "N minutes" (at least 1) for a wait of `seconds`, for people to read. */
export function minutesToWait(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}
