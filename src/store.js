// 資料載入與複習進度（加密資料檔由 WebCrypto 解密，個人進度存於 localStorage 與 Firestore）
import { decryptBytes, mimeFromPath } from './lib/crypto.js';
import { clearCachedDataKey } from './lib/keyCache.js';

const BASE = import.meta.env?.BASE_URL || './';
export const dataUrl = (p) => `${BASE}data/${p}`;
export { BASE };

const textDecoder = new TextDecoder();

function safeSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* 略過無痕模式或空間已滿 */ }
}

let activeKey = null; // { cryptoKey, version, uid }
let keyRefreshFn = null;
let cacheEpoch = 0;

let index = null;
const pageCache = new Map();
let cardsP = null;
let searchP = null;
let quizBankP = null;
const imageBlobCache = new Map();
const imagePromiseCache = new Map();

export function setDataKey(cryptoKey, { version = 1, uid = null } = {}) {
  activeKey = cryptoKey ? { cryptoKey, version, uid } : null;
}

export function setKeyRefreshHandler(fn) {
  keyRefreshFn = typeof fn === 'function' ? fn : null;
}

export function hasDataKey() {
  return !!activeKey?.cryptoKey;
}

export async function clearDataKey() {
  activeKey = null;
  await clearCachedDataKey();
}

export function clearDataCaches() {
  cacheEpoch++;
  index = null;
  pageCache.clear();
  cardsP = null;
  searchP = null;
  quizBankP = null;
  for (const url of imageBlobCache.values()) {
    try { URL.revokeObjectURL(url); } catch {}
  }
  imageBlobCache.clear();
  imagePromiseCache.clear();
}

async function fetchDecryptedBytes(url, label, fetchOpts = { cache: 'no-cache' }) {
  if (!activeKey?.cryptoKey) {
    const err = new Error('尚未取得解密金鑰');
    err.code = 'data-key/missing';
    throw err;
  }
  const r = await fetch(url, fetchOpts);
  if (!r.ok) {
    const err = new Error(`${r.status} ${label}`);
    err.status = r.status;
    throw err;
  }
  const buf = await r.arrayBuffer();
  try {
    return await decryptBytes(buf, activeKey.cryptoKey);
  } catch (e) {
    // 若金鑰已輪換且目前為舊快取金鑰，嘗試向 Firestore 重新取得一次金鑰再解密
    if (keyRefreshFn) {
      try {
        const refreshed = await keyRefreshFn();
        if (refreshed && activeKey?.cryptoKey) {
          return await decryptBytes(buf, activeKey.cryptoKey);
        }
      } catch {}
    }
    const err = new Error(`解密失敗（${label}）：${e?.message || e}`);
    err.code = 'data-key/decrypt-failed';
    throw err;
  }
}

async function getEncryptedJSON(p, fetchOpts = { cache: 'no-cache' }) {
  const { plain } = await fetchDecryptedBytes(dataUrl(p), p, fetchOpts);
  return JSON.parse(textDecoder.decode(plain));
}

export async function loadIndex() {
  if (!index) {
    const epoch = cacheEpoch;
    const loaded = await getEncryptedJSON('index.enc');
    if (epoch !== cacheEpoch) throw new Error('資料快取已重設');
    loaded.pageById = new Map(loaded.pages.map((p) => [p.id, p]));
    loaded.collById = new Map(loaded.collections.map((c) => [c.id, c]));
    index = loaded;
  }
  return index;
}
export const getIndex = () => index;

/** 檢查伺服器是否有更新版本（繞過 SW 快取並以現有金鑰解密 index.enc） */
export async function fetchLatestIndexMeta() {
  if (!activeKey?.cryptoKey) return null;
  const { plain } = await fetchDecryptedBytes(
    `${dataUrl('index.enc')}?t=${Date.now()}`,
    'index.enc',
    { cache: 'no-store' },
  );
  return JSON.parse(textDecoder.decode(plain));
}

export async function loadPage(id) {
  if (!pageCache.has(id)) {
    const epoch = cacheEpoch;
    const p = getEncryptedJSON(`pages/${id}.enc`).catch((e) => {
      if (epoch === cacheEpoch) pageCache.delete(id);
      throw e;
    });
    pageCache.set(id, p);
  }
  return pageCache.get(id);
}

export function loadCards() {
  if (!cardsP) {
    const epoch = cacheEpoch;
    cardsP = getEncryptedJSON('cards.enc').catch((e) => {
      if (epoch === cacheEpoch) cardsP = null;
      throw e;
    });
  }
  return cardsP;
}

export function loadSearch() {
  if (!searchP) {
    const epoch = cacheEpoch;
    searchP = getEncryptedJSON('search.enc')
      .then((list) => list.map((d) => ({ ...d, lower: d.text.toLowerCase() })))
      .catch((e) => {
        if (epoch === cacheEpoch) searchP = null;
        throw e;
      });
  }
  return searchP;
}

export function loadQuizBank() {
  if (!quizBankP) {
    const epoch = cacheEpoch;
    quizBankP = getEncryptedJSON('quiz-bank.enc')
      .then((d) => (d && typeof d === 'object' ? d : { pages: {} }))
      .catch(() => {
        if (epoch === cacheEpoch) quizBankP = null;
        return { pages: {} };
      });
  }
  return quizBankP;
}

export function getCachedImageUrl(encPath) {
  return imageBlobCache.get(encPath) || null;
}

/** 抓取並解密加密圖片檔，回傳對應的 Blob URL（自動快取並於登出時釋放） */
export function loadEncryptedImage(encPath) {
  if (!encPath) return Promise.reject(new Error('無效的圖片路徑'));
  const cached = imageBlobCache.get(encPath);
  if (cached) return Promise.resolve(cached);
  if (imagePromiseCache.has(encPath)) return imagePromiseCache.get(encPath);

  const epoch = cacheEpoch;
  const rel = encPath.startsWith('data/') ? encPath.slice(5) : encPath;
  const url = dataUrl(rel);
  const p = fetchDecryptedBytes(url, rel, { cache: 'default' })
    .then(({ plain }) => {
      const blob = new Blob([plain], { type: mimeFromPath(encPath) });
      const objUrl = URL.createObjectURL(blob);
      if (epoch !== cacheEpoch) {
        URL.revokeObjectURL(objUrl);
        throw new Error('圖片載入已取消');
      }
      imageBlobCache.set(encPath, objUrl);
      imagePromiseCache.delete(encPath);
      return objUrl;
    })
    .catch((e) => {
      if (epoch === cacheEpoch) imagePromiseCache.delete(encPath);
      throw e;
    });
  imagePromiseCache.set(encPath, p);
  return p;
}

// ---------- 雲端同步 hook ----------
let cloudHooks = { onSrsSave: null, onReadsSave: null };
export function setCloudHooks(h) { cloudHooks = { ...cloudHooks, ...h }; }

// ---------- 間隔重複（Leitner 盒） ----------
const KEY = 'srs-v1';
const DAY = 864e5;
const INTERVALS = [0, 1, 3, 7, 16, 35, 75]; // 盒子 0..6 對應的天數

let srs = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })();
const save = (push = true) => {
  safeSet(KEY, JSON.stringify(srs));
  if (push && cloudHooks.onSrsSave) cloudHooks.onSrsSave(srs);
};

export const cardState = (id) => srs[id];
export const getAllSrs = () => srs;
export const isDue = (id, now = Date.now()) => !srs[id] || srs[id].due <= now;
export const isNew = (id) => !srs[id];

/** grade: 0 = 再一次, 1 = 模糊, 2 = 記得 */
export function gradeCard(id, grade) {
  const s = srs[id] || { box: 0, due: 0, reps: 0 };
  if (grade === 0) s.box = 0;
  else if (grade === 1) s.box = Math.max(1, s.box);
  else s.box = Math.min(INTERVALS.length - 1, s.box + 1);
  s.reps++;
  s.last = Date.now();
  // 「再一次」10 分鐘後再出現；其餘依盒子決定天數
  s.due = grade === 0 ? Date.now() + 10 * 60e3 : startOfDay(Date.now() + INTERVALS[s.box] * DAY);
  srs[id] = s;
  save();
  return s;
}
const startOfDay = (t) => { const d = new Date(t); d.setHours(4, 0, 0, 0); return d.getTime(); };

export function srsStats(cards) {
  let due = 0; let fresh = 0; let learned = 0;
  for (const c of cards) {
    const s = srs[c.id];
    if (!s) fresh++;
    else { if (s.box >= 3) learned++; if (s.due <= Date.now()) due++; }
  }
  return { due, fresh, learned, total: cards.length };
}

export function mergeSrsCloud(remote) {
  if (!remote || typeof remote !== 'object') return false;
  let changed = false;
  for (const [id, r] of Object.entries(remote)) {
    const l = srs[id];
    if (!l || (r.last || 0) > (l.last || 0)) {
      srs[id] = r;
      changed = true;
    }
  }
  if (changed) save(false);
  return changed;
}

export function resetSrs() { srs = {}; save(); }
export function exportSrs() { return JSON.stringify(srs); }
export function importSrs(json) { srs = JSON.parse(json); save(); }

// ---------- 閱讀紀錄（三態：unread / reading / done） ----------
const READS_KEY = 'reads-v2';
let reads = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(READS_KEY));
    if (raw && typeof raw === 'object') return raw;
    // 相容舊版 reads-v1
    const old = JSON.parse(localStorage.getItem('reads-v1')) || {};
    const out = {};
    for (const [pid, info] of Object.entries(old)) {
      if (info && (info.status || info.count > 0)) {
        out[pid] = { status: info.status || 'reading', updatedAt: info.updatedAt || info.lastRead || Date.now() };
      }
    }
    return out;
  } catch { return {}; }
})();

const saveReads = (push = true) => {
  safeSet(READS_KEY, JSON.stringify(reads));
  if (push && cloudHooks.onReadsSave) cloudHooks.onReadsSave(reads);
};

export const getRead = (pid) => {
  const r = reads[pid];
  if (!r) return null;
  const status = r.status || (r.count > 0 ? 'reading' : 'unread');
  return status === 'unread' ? null : { status, updatedAt: r.updatedAt || r.lastRead || 0 };
};

export const getReadStatus = (pid) => getRead(pid)?.status || 'unread';
export const getAllReads = () => reads;

export function setReadStatus(pid, status) {
  if (!['unread', 'reading', 'done'].includes(status)) return 'unread';
  reads[pid] = { status, updatedAt: Date.now() };
  saveReads();
  return status;
}

export function readCounts(pages = []) {
  let done = 0; let reading = 0;
  for (const p of pages) {
    const st = getReadStatus(p.id);
    if (st === 'done') done++;
    else if (st === 'reading') reading++;
  }
  const total = pages.length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const readingPct = total ? Math.round((reading / total) * 100) : 0;
  return { done, reading, unread: total - done - reading, total, pct, readingPct };
}

export function getRecentReads(limit = 6) {
  return Object.entries(reads)
    .map(([pid, r]) => ({ pid, status: r?.status || (r?.count > 0 ? 'reading' : 'unread'), updatedAt: r?.updatedAt || r?.lastRead || 0 }))
    .filter((x) => x.status !== 'unread')
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

export function mergeReadsCloud(remote) {
  if (!remote || typeof remote !== 'object') return false;
  let changed = false;
  for (const [pid, r] of Object.entries(remote)) {
    if (!r || typeof r !== 'object') continue;
    const rt = r.updatedAt || r.lastRead || 0;
    const l = reads[pid];
    const lt = l ? (l.updatedAt || l.lastRead || 0) : 0;
    if (!l || rt > lt) {
      reads[pid] = { status: r.status || (r.count > 0 ? 'reading' : 'unread'), updatedAt: rt };
      changed = true;
    }
  }
  if (changed) saveReads(false);
  return changed;
}

export function replaceReads(next) {
  reads = next && typeof next === 'object' ? { ...next } : {};
  saveReads(false);
}

// ---------- 錯題本 & 測驗紀錄 ----------
const QUIZ_KEY = 'quiz-v1';
let quizData = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(QUIZ_KEY));
    if (raw && typeof raw === 'object') return { stats: raw.stats || {}, mistakes: raw.mistakes || {} };
  } catch {}
  return { stats: {}, mistakes: {} };
})();
const saveQuiz = (push = true) => {
  safeSet(QUIZ_KEY, JSON.stringify(quizData));
  if (push && cloudHooks.onQuizSave) cloudHooks.onQuizSave(quizData);
};

export const getAllQuiz = () => quizData;
export const getQuizStats = (pid) => quizData.stats[pid] || null;
export const getMistakes = () => Object.values(quizData.mistakes).sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));

export function recordQuizResult(records = []) {
  const now = Date.now();
  for (const r of records) {
    const q = r.q;
    if (!q?.id) continue;
    // 更新每章答題統計
    if (q.pid) {
      const s = quizData.stats[q.pid] || { right: 0, total: 0, lastAt: 0 };
      s.total++;
      if (r.ok) s.right++;
      s.lastAt = now;
      quizData.stats[q.pid] = s;
    }
    // 錯題本：答錯加入/累計，答對可移除（或保留到使用者手動清除）
    if (!r.ok) {
      const prev = quizData.mistakes[q.id];
      quizData.mistakes[q.id] = {
        q,
        wrongCount: (prev?.wrongCount || 0) + 1,
        lastAt: now,
      };
    } else if (quizData.mistakes[q.id]) {
      delete quizData.mistakes[q.id];
    }
  }
  saveQuiz();
}

export function removeMistake(qid) {
  if (quizData.mistakes[qid]) {
    delete quizData.mistakes[qid];
    saveQuiz();
  }
}

export function clearMistakes() {
  quizData.mistakes = {};
  saveQuiz();
}

export function mergeQuizCloud(remote) {
  if (!remote || typeof remote !== 'object') return false;
  let changed = false;
  if (remote.stats && typeof remote.stats === 'object') {
    for (const [pid, r] of Object.entries(remote.stats)) {
      const l = quizData.stats[pid];
      if (!l || (r.lastAt || 0) > (l.lastAt || 0)) {
        quizData.stats[pid] = r;
        changed = true;
      }
    }
  }
  if (remote.mistakes && typeof remote.mistakes === 'object') {
    for (const [qid, r] of Object.entries(remote.mistakes)) {
      const l = quizData.mistakes[qid];
      if (!l || (r.lastAt || 0) > (l.lastAt || 0)) {
        quizData.mistakes[qid] = r;
        changed = true;
      }
    }
  }
  if (changed) saveQuiz(false);
  return changed;
}

export function replaceQuiz(next) {
  quizData = next && typeof next === 'object'
    ? { stats: next.stats || {}, mistakes: next.mistakes || {} }
    : { stats: {}, mistakes: {} };
  saveQuiz(false);
}

// ---------- 個人書籤與臨床筆記 ----------
const NOTES_KEY = 'notes-v1';
let notesData = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(NOTES_KEY));
    if (raw && typeof raw === 'object') return { bookmarks: raw.bookmarks || {}, memos: raw.memos || {} };
  } catch {}
  return { bookmarks: {}, memos: {} };
})();
const saveNotes = (push = true) => {
  safeSet(NOTES_KEY, JSON.stringify(notesData));
  if (push && cloudHooks.onNotesSave) cloudHooks.onNotesSave(notesData);
};

export const getAllNotes = () => notesData;
export const getBookmarks = () => Object.values(notesData.bookmarks).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
export const isBookmarked = (key) => !!notesData.bookmarks[key];
export const getMemo = (pid) => notesData.memos[pid]?.text || '';

export function toggleBookmark({ pid, pageTitle, blockId = '', label = '' }) {
  const key = blockId ? `${pid}:${blockId}` : pid;
  if (notesData.bookmarks[key]) {
    delete notesData.bookmarks[key];
    saveNotes();
    return false;
  }
  notesData.bookmarks[key] = { key, pid, pageTitle, blockId, label: label || pageTitle, createdAt: Date.now() };
  saveNotes();
  return true;
}

export function removeBookmark(key) {
  if (notesData.bookmarks[key]) {
    delete notesData.bookmarks[key];
    saveNotes();
  }
}

export function setMemo(pid, text) {
  const clean = String(text || '').trim();
  if (!clean) delete notesData.memos[pid];
  else notesData.memos[pid] = { pid, text: clean, updatedAt: Date.now() };
  saveNotes();
}

export function mergeNotesCloud(remote) {
  if (!remote || typeof remote !== 'object') return false;
  let changed = false;
  if (remote.bookmarks && typeof remote.bookmarks === 'object') {
    for (const [k, r] of Object.entries(remote.bookmarks)) {
      const l = notesData.bookmarks[k];
      if (!l || (r.createdAt || 0) > (l.createdAt || 0)) {
        notesData.bookmarks[k] = r;
        changed = true;
      }
    }
  }
  if (remote.memos && typeof remote.memos === 'object') {
    for (const [pid, r] of Object.entries(remote.memos)) {
      const l = notesData.memos[pid];
      if (!l || (r.updatedAt || 0) > (l.updatedAt || 0)) {
        notesData.memos[pid] = r;
        changed = true;
      }
    }
  }
  if (changed) saveNotes(false);
  return changed;
}

export function replaceNotes(next) {
  notesData = next && typeof next === 'object'
    ? { bookmarks: next.bookmarks || {}, memos: next.memos || {} }
    : { bookmarks: {}, memos: {} };
  saveNotes(false);
}

// ---------- 偏好設定 ----------
export const prefs = {
  get(k, d) { try { const v = localStorage.getItem(`pref:${k}`); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { safeSet(`pref:${k}`, JSON.stringify(v)); },
};
