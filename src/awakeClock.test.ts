import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('awake clock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    vi.stubGlobal('window', { setInterval: globalThis.setInterval });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('counts the time Galaxy runs, and of a gap without the CPU only a tick', async () => {
    const { awakeNow, startAwakeClock } = await import('./awakeClock');
    startAwakeClock();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(awakeNow()).toBe(10_000);

    // Asleep for 15 minutes: the timer doesn't run, the wall clock moves on.
    vi.setSystemTime(Date.now() + 15 * 60_000);
    // Woken for 10 seconds: its first tick spans the sleep, and counts a tick's worth; the 10 seconds count, the 15
    // minutes don't.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(awakeNow()).toBe(10_000 + 10_000);
  });

  it('counts a late tick (a busy page, a throttled timer) in full', async () => {
    const { awakeNow, startAwakeClock } = await import('./awakeClock');
    startAwakeClock();

    vi.setSystemTime(Date.now() + 8_000);
    expect(awakeNow()).toBe(8_000);
  });
});
