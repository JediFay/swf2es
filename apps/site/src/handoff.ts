// A file chosen or dropped on the home page, handed to the player page: kept in the browser's
// IndexedDB under one key, then taken, and so removed, as the player page opens it with
// ?open=dropped. A File cannot travel in a URL, and either way it never leaves the browser.

const DATABASE = "swf2es-handoff";
const STORE = "files";
const KEY = "next";

/** The query the player page opens a handed file by. */
export const HANDOFF_QUERY = "open=dropped";

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

/** Keep `file` for the player page, over one kept before. */
export async function keepFile(file: File): Promise<void> {
  const db = await database();
  try {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).put(file, KEY);
    await done(transaction);
  } finally {
    db.close();
  }
}

/** The file kept for the player page, removed as it is taken; null if there is none. */
export async function takeFile(): Promise<File | null> {
  const db = await database();
  try {
    const transaction = db.transaction(STORE, "readwrite");
    const store = transaction.objectStore(STORE);
    const request = store.get(KEY);
    store.delete(KEY);
    await done(transaction);
    return request.result instanceof File ? request.result : null;
  } finally {
    db.close();
  }
}
