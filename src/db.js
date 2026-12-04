// Bas Hantu — D1 circuit breaker.
//
// When D1 errors (daily read limit exceeded, transient unavailability),
// read endpoints must NEVER fall through to "Not detected" — a ghost
// verdict needs live data behind it. This wrapper catches D1 errors and
// lets each caller degrade explicitly: last known status marked stale,
// or "Insufficient data" with the reason. A module-level breaker also
// trips for 60 s after a limit-style error so subsequent requests skip
// D1 entirely instead of hammering a throttled database.

let breakerOpenUntil = 0;

/** Does this error look like the daily-read-limit / quota class? */
export function isLimitError(e) {
  const msg = String(e && e.message ? e.message : e);
  return /limit|quota|exceeded|too many|D1_ERROR/i.test(msg);
}

export function breakerOpen() {
  return Date.now() < breakerOpenUntil;
}

/** Run a D1 read; on error, trip the breaker and return null. */
export async function safeRead(fn) {
  if (breakerOpen()) return null;
  try {
    return await fn();
  } catch (e) {
    if (isLimitError(e)) breakerOpenUntil = Date.now() + 60_000;
    // callers treat null as "D1 unavailable" and degrade explicitly
    console.error(`D1 read failed: ${e && e.message}`);
    return null;
  }
}

/** Test hook: reset the breaker. */
export function resetBreaker() {
  breakerOpenUntil = 0;
}
