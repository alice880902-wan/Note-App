// 本機離線解密金鑰快取（以 IndexedDB 儲存不可匯出的 CryptoKey）
//
// 安全與離線取捨：
// - 授權使用者登入後，會把從 Firestore 取得的金鑰匯入為 extractable=false 的 CryptoKey
//   並快取於 IndexedDB，以支援離線開啟 PWA 閱讀已快取的加密筆記。
// - 登出或切換帳號／未授權時立即呼叫 clearCachedDataKey() 清除快取。

const DB_NAME = 'note-app-key-cache';
const STORE_NAME = 'keys';
const RECORD_ID = 'dataKey';

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open key cache DB'));
  });
}

export async function loadCachedDataKey(uid) {
  if (!uid) return null;
  let db;
  try {
    db = await openDb();
    const record = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(RECORD_ID);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    if (!record || record.uid !== uid || !record.cryptoKey) return null;
    return {
      cryptoKey: record.cryptoKey,
      version: record.version || 1,
      cachedAt: record.cachedAt || 0,
    };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function saveCachedDataKey(uid, cryptoKey, version = 1) {
  if (!uid || !cryptoKey) return;
  let db;
  try {
    db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(
        { uid, cryptoKey, version, cachedAt: Date.now() },
        RECORD_ID,
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    // 略過無痕模式或儲存空間不足（改以記憶體保存至分頁關閉）
  } finally {
    db?.close();
  }
}

export async function clearCachedDataKey() {
  let db;
  try {
    db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    // 若 DB 尚未建立或瀏覽器封鎖 IndexedDB，忽略即可
  } finally {
    db?.close();
  }
}
