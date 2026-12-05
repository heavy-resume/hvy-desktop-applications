/**
 * One object store of an IndexedDB database of the app's own (its webview's storage, on this computer, for this user):
 * opened once, when first used, and each request in a transaction of its own.
 */
export function indexedStore(databaseName: string, storeName: string, upgrade: (db: IDBDatabase) => void) {
  let opened: Promise<IDBDatabase> | null = null;
  const open = () => {
    opened ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => upgrade(request.result);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error(`Unable to open ${databaseName}.`));
    });
    return opened;
  };
  return async function storeRequest<T>(mode: IDBTransactionMode, callback: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const request = callback(transaction.objectStore(storeName));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error(`${databaseName} request failed.`));
      transaction.onerror = () => reject(transaction.error ?? new Error(`${databaseName} transaction failed.`));
    });
  };
}

export function canUseIndexedStore(): boolean {
  return typeof indexedDB !== 'undefined' && typeof Blob !== 'undefined';
}
