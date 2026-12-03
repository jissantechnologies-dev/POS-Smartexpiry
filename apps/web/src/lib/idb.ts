/**
 * A tiny key-value store on IndexedDB for the offline till (catalogue snapshot, queued bills,
 * held bills, invoice counter). One database, one object store.
 */
const DB = "smartexpiry-till";
const STORE = "kv";
let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { opening = null; reject(req.error); };
  });
  return opening;
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return open().then((db) => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result as T);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

export const idbGet = <T,>(key: string) => run<T | undefined>("readonly", (s) => s.get(key));
export const idbSet = (key: string, value: unknown) => run<IDBValidKey>("readwrite", (s) => s.put(value, key));
export const idbDel = (key: string) => run<undefined>("readwrite", (s) => s.delete(key));

/** Read-modify-write of one key, serialised per key within this tab. */
const chains = new Map<string, Promise<unknown>>();
export function idbUpdate<T>(key: string, fn: (v: T | undefined) => T): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.then(async () => {
    const v = fn(await idbGet<T>(key));
    await idbSet(key, v);
    return v;
  });
  chains.set(key, next.catch(() => undefined));
  return next;
}
