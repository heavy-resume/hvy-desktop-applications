/**
 * Where a document's queues keep the results their scripts collect (`on_drained`) until the scripts have processed them
 * and the document has been saved: on this computer only, a temporary store (the app's own, queueSpoolStore.ts). Each
 * result is the target's answer as JSON text, kept by its queue and its entry's idempotency key.
 */
export interface QueueSpool {
  put(queueId: string, idempotencyKey: string, resultJson: string): Promise<void>;
  /** Null when it isn't there (stored on another computer, or cleared). */
  get(queueId: string, idempotencyKey: string): Promise<string | null>;
  remove(entries: Array<{ queueId: string; idempotencyKey: string }>): Promise<void>;
}

/** A spool in memory: for documents and tests with nowhere else to keep one. */
export function memoryQueueSpool(): QueueSpool {
  const kept = new Map<string, string>();
  const id = (queueId: string, idempotencyKey: string) => `${queueId}\u0000${idempotencyKey}`;
  return {
    async put(queueId, idempotencyKey, resultJson) {
      kept.set(id(queueId, idempotencyKey), resultJson);
    },
    async get(queueId, idempotencyKey) {
      return kept.get(id(queueId, idempotencyKey)) ?? null;
    },
    async remove(entries) {
      for (const entry of entries) kept.delete(id(entry.queueId, entry.idempotencyKey));
    },
  };
}
