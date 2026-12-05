import { describe, expect, it } from 'vitest';
import { MockHost } from '../test/webAutomation/mockHost';
import { VirtualClock } from '../test/webAutomation/virtualClock';
import { createWebAutomation, createWebAutomationRuntime, type DrainedResult } from './entryPoints';
import { DEFAULT_QUEUE_CONFIG } from './queue';
import { memoryQueueSpool, type QueueSpool } from './queueSpool';
import { createMemorySettingsStore } from './settings';

/** A document with two queues whose calls answer with what they were asked, and a spool to keep results in. */
function open(spool: QueueSpool = memoryQueueSpool()) {
  const clock = new VirtualClock();
  let ids = 0;
  const runtime = createWebAutomationRuntime({ host: new MockHost([]), clock, random: () => 0, settings: createMemorySettingsStore(), profiles: () => [], createId: () => `id-${++ids}` });
  const automation = createWebAutomation(runtime, {
    documentPath: () => 'doc',
    callPlugin: async (_pluginId, _method, args) => {
      await clock.sleep(10);
      if (args.input === 'missing') throw new Error('Not found.');
      return { status: 200, body: { asked: args.input } };
    },
    isPluginAuthorized: () => true,
    webApiOrigin: () => null,
    profileName: () => null,
    linkOwner: () => null,
    startPagesChecked: () => undefined,
    spool,
  });
  const config = { ...DEFAULT_QUEUE_CONFIG, concurrency: 1, minIntervalMs: 0, jitterMs: 0, retry: { ...DEFAULT_QUEUE_CONFIG.retry, maxAttempts: 1 } };
  for (const queueId of ['quotes', 'chains']) automation.openQueue(queueId, { pluginId: 'test', method: 'call', args: {} }, config);
  const settle = () => clock.runUntil(() => !automation.isBusy());
  return { automation, clock, settle };
}

describe('collected queue results (on_drained)', () => {
  it('processes both queues\' results together once both are drained, each once', async () => {
    const { automation, settle } = open();
    const rounds: DrainedResult[][] = [];
    automation.onQueuesDrained(['quotes', 'chains'], async (results) => {
      rounds.push(results);
      return true;
    });
    automation.enqueue('quotes', 'q1', 'a');
    automation.enqueue('chains', 'c1', 'b');
    automation.enqueue('chains', 'c2', 'missing');
    await settle();

    expect(rounds).toHaveLength(1);
    expect(rounds[0].map((result) => [result.queueId, result.key, result.status, result.result && JSON.parse(result.result)])).toEqual([
      ['quotes', 'q1', 'done', { status: 200, body: { asked: 'a' } }],
      ['chains', 'c1', 'done', { status: 200, body: { asked: 'b' } }],
      ['chains', 'c2', 'failed', null],
    ]);
    expect(automation.isBusy()).toBe(false);
  });

  it('gives a round to the handler registered while its script run was replaced', async () => {
    const { automation, settle } = open();
    const handled: string[][] = [];
    automation.onQueuesDrained(['quotes', 'chains'], async () => {
      // The load script ran again meanwhile: this run's handler is gone, and a new one is registered.
      automation.onQueuesDrained(['quotes', 'chains'], async (results) => {
        handled.push(results.map((result) => result.key));
        return true;
      });
      return false;
    });
    automation.enqueue('quotes', 'q1', 'a');
    await settle();
    expect(handled).toEqual([['q1']]);
  });

  it('processes nothing when a result is missing from the spool, and pauses its queues saying why', async () => {
    const spool = memoryQueueSpool();
    const { automation, settle } = open({ ...spool, get: async () => null });
    let processed = 0;
    automation.onQueuesDrained(['quotes', 'chains'], async () => {
      processed += 1;
      return true;
    });
    automation.enqueue('quotes', 'q1', 'a');
    await settle();
    expect(processed).toBe(0);
    expect(automation.getState().queues.quotes).toMatchObject({ paused: true, pauseReason: 'spool' });
    expect(automation.isBusy()).toBe(false);
  });

  it('lets the spool go of processed results once the document is saved after them', async () => {
    const kept = memoryQueueSpool();
    const removed: string[] = [];
    const { automation, settle } = open({ ...kept, remove: async (entries) => {
      removed.push(...entries.map((entry) => entry.idempotencyKey));
    } });
    automation.onQueuesDrained(['quotes', 'chains'], async () => true);
    automation.enqueue('quotes', 'q1', 'a');
    await settle();
    expect(removed).toEqual([]);
    automation.savedQueueState('quotes');
    automation.queuesSaved();
    expect(removed).toEqual(['id-1']);
  });

  it('takes on_result or on_drained for a queue, not both', () => {
    const { automation } = open();
    automation.onQueuesDrained(['quotes'], async () => true);
    expect(() => automation.onQueueResult('quotes', () => undefined)).toThrow(/not both/);
  });
});
