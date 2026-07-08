/* window.storage polyfill — IndexedDB backed, same shape as the
   Claude artifact storage API (get/set/delete/list). Only defines
   itself if window.storage isn't already provided by the host.
   Guards every IndexedDB call with a timeout: some browsers'
   privacy modes (e.g. Brave Shields in private windows) silently
   block IndexedDB requests without ever firing onsuccess/onerror,
   which would otherwise hang the app forever. If that happens we
   fall back to an in-memory store so the app still works for the
   current session (just without persistence). */
(function () {
  if (window.storage) return;

  const DB_NAME = "sixmonth-db";
  const STORE = "kv";
  const TIMEOUT_MS = 2500;
  let dbPromise = null;
  let useMemoryFallback = false;
  const memory = new Map();

  function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("storage timeout")), ms);
      promise.then(
        (v) => { clearTimeout(t); resolve(v); },
        (e) => { clearTimeout(t); reject(e); }
      );
    });
  }

  function openDB() {
    if (useMemoryFallback) return Promise.reject(new Error("memory fallback active"));
    if (dbPromise) return dbPromise;
    dbPromise = withTimeout(
      new Promise((resolve, reject) => {
        if (!window.indexedDB) return reject(new Error("no indexedDB"));
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error("indexedDB open failed"));
        req.onblocked = () => reject(new Error("indexedDB blocked"));
      }),
      TIMEOUT_MS
    ).catch((e) => {
      useMemoryFallback = true;
      dbPromise = null;
      throw e;
    });
    return dbPromise;
  }

  async function withStore(mode, fn) {
    const db = await openDB();
    return withTimeout(
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const store = tx.objectStore(STORE);
        const result = fn(store);
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(new Error("transaction aborted"));
      }),
      TIMEOUT_MS
    );
  }

  window.storage = {
    async get(key) {
      if (useMemoryFallback) {
        if (!memory.has(key)) throw new Error("not found");
        return { key, value: memory.get(key), shared: false };
      }
      try {
        const req = await withStore("readonly", (s) => s.get(key));
        return new Promise((resolve, reject) => {
          req.onsuccess = () => {
            if (req.result === undefined) return reject(new Error("not found"));
            resolve({ key, value: req.result, shared: false });
          };
          req.onerror = () => reject(req.error);
        });
      } catch (e) {
        if (!memory.has(key)) throw new Error("not found");
        return { key, value: memory.get(key), shared: false };
      }
    },
    async set(key, value) {
      memory.set(key, value); /* always mirror to memory so state survives even if IDB fails mid-session */
      try {
        await withStore("readwrite", (s) => s.put(value, key));
      } catch (e) { /* memory fallback already holds it */ }
      return { key, value, shared: false };
    },
    async delete(key) {
      memory.delete(key);
      try { await withStore("readwrite", (s) => s.delete(key)); } catch (e) {}
      return { key, deleted: true, shared: false };
    },
    async list(prefix) {
      if (useMemoryFallback) {
        let keys = Array.from(memory.keys());
        if (prefix) keys = keys.filter((k) => String(k).startsWith(prefix));
        return { keys, prefix, shared: false };
      }
      try {
        const db = await openDB();
        return await withTimeout(
          new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, "readonly");
            const store = tx.objectStore(STORE);
            const req = store.getAllKeys();
            req.onsuccess = () => {
              let keys = req.result;
              if (prefix) keys = keys.filter((k) => String(k).startsWith(prefix));
              resolve({ keys, prefix, shared: false });
            };
            req.onerror = () => reject(req.error);
          }),
          TIMEOUT_MS
        );
      } catch (e) {
        let keys = Array.from(memory.keys());
        if (prefix) keys = keys.filter((k) => String(k).startsWith(prefix));
        return { keys, prefix, shared: false };
      }
    },
  };
})();
