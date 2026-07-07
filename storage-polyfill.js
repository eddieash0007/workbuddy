/* window.storage polyfill — IndexedDB backed, same shape as the
   Claude artifact storage API (get/set/delete/list). Only defines
   itself if window.storage isn't already provided by the host. */
(function () {
  if (window.storage) return;

  const DB_NAME = "sixmonth-db";
  const STORE = "kv";
  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function withStore(mode, fn) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const store = tx.objectStore(STORE);
      const result = fn(store);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
    });
  }

  window.storage = {
    async get(key) {
      const req = await withStore("readonly", (s) => s.get(key));
      return new Promise((resolve, reject) => {
        req.onsuccess = () => {
          if (req.result === undefined) return reject(new Error("not found"));
          resolve({ key, value: req.result, shared: false });
        };
        req.onerror = () => reject(req.error);
      });
    },
    async set(key, value) {
      await withStore("readwrite", (s) => s.put(value, key));
      return { key, value, shared: false };
    },
    async delete(key) {
      await withStore("readwrite", (s) => s.delete(key));
      return { key, deleted: true, shared: false };
    },
    async list(prefix) {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const store = tx.objectStore(STORE);
        const req = store.getAllKeys();
        req.onsuccess = () => {
          let keys = req.result;
          if (prefix) keys = keys.filter((k) => String(k).startsWith(prefix));
          resolve({ keys, prefix, shared: false });
        };
        req.onerror = () => reject(req.error);
      });
    },
  };
})();
