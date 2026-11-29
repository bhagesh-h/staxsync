/**
 * The capture queue: every capture (record + PDF bytes) is kept in the extension's IndexedDB until
 * the website confirms it is saved, so nothing is lost if the website tab is closed, locked or
 * the browser restarts.
 */

const DB = "staxsync-captures";
const STORE = "captures";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req && req.result);
    tx.onerror = () => reject(tx.error);
  });
}

export const queue = {
  put: (capture) => run("readwrite", (s) => s.put(capture)),
  get: (id) => run("readonly", (s) => s.get(id)),
  all: () => run("readonly", (s) => s.getAll()),
  remove: (id) => run("readwrite", (s) => s.delete(id)),
};
