import { requireSlot, slotsNamespace, validSlot } from './save-slots.js';

const STORE = 'slots';

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionComplete(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function openDatabase(factory, name) {
  return new Promise((resolve, reject) => {
    let blocked = false;
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = () => { db.close(); };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(Error('IndexedDB open blocked'));
    };
  });
}

export async function openIndexedDBSlots(game, options = {}) {
  const factory = options.indexedDB ?? globalThis.indexedDB;
  if (factory == null) throw Error('IndexedDB is unavailable');
  const name = slotsNamespace(game).slice(0, -1);
  const db = await openDatabase(factory, name);

  return {
    async write(slot, text) {
      requireSlot(slot);
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(text, slot);
      await transactionComplete(tx);
    },
    async read(slot) {
      requireSlot(slot);
      const tx = db.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).get(slot);
      const [text] = await Promise.all([requestResult(request), transactionComplete(tx)]);
      if (text === undefined) throw Error('No save in slot ' + slot);
      return text;
    },
    async list() {
      const tx = db.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).getAllKeys();
      const [keys] = await Promise.all([requestResult(request), transactionComplete(tx)]);
      return keys.filter(validSlot).sort();
    },
    async remove(slot) {
      requireSlot(slot);
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(slot);
      await transactionComplete(tx);
    },
    close() { db.close(); }
  };
}
