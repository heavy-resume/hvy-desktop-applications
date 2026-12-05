/**
 * How long Galaxy has had the CPU: a tick every 2 seconds notes the time, and the time since the last tick counts only
 * when it's close to 2 seconds. A longer gap is time Galaxy didn't run (the computer asleep, or Galaxy suspended), and
 * only a tick's worth of it counts, so 10 seconds of a short wake counts as 10 seconds, however long the sleep around
 * it. Kept in memory: it starts at 0 with the page.
 */
const TICK_MS = 2_000;
/** A gap up to this long is a late tick (a busy page, a throttled timer), all of it counted; longer is a gap. */
const LATE_TICK_MS = 10_000;

let awakeMs = 0;
let lastTickAt: number | null = null;

function tick(): void {
  const now = Date.now();
  if (lastTickAt !== null) {
    const gap = now - lastTickAt;
    awakeMs += gap <= LATE_TICK_MS ? gap : TICK_MS;
  }
  lastTickAt = now;
}

/** Starts the clock; once. */
export function startAwakeClock(): void {
  if (lastTickAt !== null) return;
  lastTickAt = Date.now();
  window.setInterval(tick, TICK_MS);
}

/** Milliseconds awake since the clock started, up to now (the time since the last tick counted as a tick would). */
export function awakeNow(): number {
  tick();
  return awakeMs;
}
