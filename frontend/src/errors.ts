/**
 * Reports whether a rejected binding call failed because the app is closing.
 * Go marks that error with the cause {"code": "closed"} (spec §4.7,
 * docs/errors.md §3); the app closes soon, so callers show no dialog.
 */
export function isAppClosing(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const cause: unknown = err.cause;
  return (
    typeof cause === "object" && cause !== null && (cause as { code?: unknown }).code === "closed"
  );
}
