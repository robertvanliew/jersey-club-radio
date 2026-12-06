/** Your own audio files, kept in this browser so a project survives a reload. One record per track id.
 *  A second store keeps small settings that can't go in localStorage, like the project file's handle. */
const DB = 'jcr-studio', STORE = 'audio', META = 'meta';

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE);
      if (!r.result.objectStoreNames.contains(META)) r.result.createObjectStore(META);
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>, store = STORE): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((res, rej) => {
      const tx = db.transaction(store, mode), req = fn(tx.objectStore(store));
      tx.oncomplete = () => res(req.result);
      tx.onerror = tx.onabort = () => rej(tx.error);
    });
  } finally { db.close(); }
}

export const putAudio = (id: string, bytes: ArrayBuffer) => run('readwrite', s => s.put(bytes, id)).then(() => true, () => false);
export const getAudio = (id: string) => run<ArrayBuffer | undefined>('readonly', s => s.get(id)).catch(() => undefined);
export const deleteAudio = (id: string) => run('readwrite', s => s.delete(id)).catch(() => undefined);
export const clearAudio = () => run('readwrite', s => s.clear()).catch(() => undefined);

export const putMeta = (key: string, value: unknown) => run('readwrite', s => s.put(value, key), META).then(() => true, () => false);
export const getMeta = <T,>(key: string) => run<T | undefined>('readonly', s => s.get(key), META).catch(() => undefined);
export const deleteMeta = (key: string) => run('readwrite', s => s.delete(key), META).catch(() => undefined);
