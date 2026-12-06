/** Your own audio files, kept in this browser so a project survives a reload. One record per track id. */
const DB = 'jcr-studio', STORE = 'audio';

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((res, rej) => {
      const tx = db.transaction(STORE, mode), req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => res(req.result);
      tx.onerror = tx.onabort = () => rej(tx.error);
    });
  } finally { db.close(); }
}

export const putAudio = (id: string, bytes: ArrayBuffer) => run('readwrite', s => s.put(bytes, id)).then(() => true, () => false);
export const getAudio = (id: string) => run<ArrayBuffer | undefined>('readonly', s => s.get(id)).catch(() => undefined);
export const deleteAudio = (id: string) => run('readwrite', s => s.delete(id)).catch(() => undefined);
export const clearAudio = () => run('readwrite', s => s.clear()).catch(() => undefined);
