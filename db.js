// 目前這份 SOP 存在 IndexedDB(含截圖),重新整理或關閉後還在
function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('sop-recorder', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('docs');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function run(mode, op) {
  const db = await open();
  try {
    return await new Promise((res, rej) => {
      const tx = db.transaction('docs', mode);
      const q = op(tx.objectStore('docs'));
      tx.oncomplete = () => res(q.result);
      tx.onerror = tx.onabort = () => rej(tx.error || q.error);
    });
  } finally { db.close(); }
}
export const dbGet = (k) => run('readonly', (s) => s.get(k));
export const dbSet = (k, v) => run('readwrite', (s) => s.put(v, k));
export const dbDel = (k) => run('readwrite', (s) => s.delete(k));
