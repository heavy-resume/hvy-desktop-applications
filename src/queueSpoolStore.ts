import { documentEncryptionKeyring } from './documentKeys';
import { importAesGcmKey } from './encryptedFolders';
import { indexedStore } from './indexedStore';
import type { QueueSpool } from './webAutomation/queueSpool';

/**
 * The queue spool (webAutomation/queueSpool.ts) in the app's own IndexedDB storage: on this computer, for this user,
 * never with the document. An encrypted document's results are encrypted with its own key (AES-256-GCM, as encrypted
 * folders use it). Left over (a document closed without saving after its results were processed), they are cleared at
 * startup after a week.
 */
const SPOOL_DB_NAME = 'hvy-galaxy-queue-spool';
const SPOOL_STORE = 'results';
const SPOOL_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

interface SpoolRecord {
  id: string;
  createdAt: number;
  /** The document key it is encrypted with; null when the document isn't encrypted. */
  keyId: string | null;
  nonce: Uint8Array | null;
  data: Uint8Array;
}

const spoolRequest = indexedStore(SPOOL_DB_NAME, SPOOL_STORE, (db) => {
  if (!db.objectStoreNames.contains(SPOOL_STORE)) db.createObjectStore(SPOOL_STORE, { keyPath: 'id' }).createIndex('createdAt', 'createdAt');
});

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * A document's spool. `documentKey` is the document's automation key (its file reference); `encryption` is the
 * document's own, read as each result is kept.
 */
export function indexedQueueSpool(documentKey: () => string, encryption: () => { keyId: string; encrypted: boolean } | undefined): QueueSpool {
  const id = (queueId: string, idempotencyKey: string) => `${documentKey()}\u0000${queueId}\u0000${idempotencyKey}`;
  return {
    async put(queueId, idempotencyKey, resultJson) {
      const plaintext = encoder.encode(resultJson);
      const encrypted = encryption();
      const keyId = encrypted?.encrypted ? encrypted.keyId : null;
      let record: SpoolRecord = { id: id(queueId, idempotencyKey), createdAt: Date.now(), keyId: null, nonce: null, data: plaintext };
      if (keyId) {
        const nonce = crypto.getRandomValues(new Uint8Array(12));
        const key = await importAesGcmKey(documentEncryptionKeyring()[keyId], ['encrypt']);
        record = { ...record, keyId, nonce, data: new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plaintext)) };
      }
      await spoolRequest('readwrite', (store) => store.put(record));
    },
    async get(queueId, idempotencyKey) {
      const record = await spoolRequest<SpoolRecord | undefined>('readonly', (store) => store.get(id(queueId, idempotencyKey)));
      if (!record) return null;
      if (!record.keyId || !record.nonce) return decoder.decode(record.data);
      const key = await importAesGcmKey(documentEncryptionKeyring()[record.keyId], ['decrypt']);
      return decoder.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: record.nonce.slice() }, key, record.data.slice()));
    },
    async remove(entries) {
      await Promise.all(entries.map((entry) => spoolRequest('readwrite', (store) => store.delete(id(entry.queueId, entry.idempotencyKey)))));
    },
  };
}

/** At startup: what was kept more than a week ago is cleared. */
export async function sweepQueueSpool(): Promise<void> {
  const stale = IDBKeyRange.upperBound(Date.now() - SPOOL_RETENTION_MS);
  const ids = await spoolRequest<IDBValidKey[]>('readonly', (store) => store.index('createdAt').getAllKeys(stale));
  await Promise.all(ids.map((key) => spoolRequest('readwrite', (store) => store.delete(key))));
}
