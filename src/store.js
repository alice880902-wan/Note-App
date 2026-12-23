// 資料載入與複習進度（存在 localStorage）

const BASE = import.meta.env.BASE_URL || './';
export const dataUrl = (p) => `${BASE}data/${p}`;
export { BASE };

function safeSet(key, value) {
  try { localStorage.setItem(key, value); } catch { /* 略過無痕模式或空間已滿 */ }
}

let index = null;
const pageCache = new Map();
let cardsP = null;
let searchP = null;
let quizBankP = null;

async function getJSON(p) {
  // no-cache：每次都向伺服器確認是否有新版本（離線時由 Service Worker 回傳快取）
  const r = await fetch(dataUrl(p), { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${r.status} ${p}`);
  return r.json();
}

export async function loadIndex() {
  if (!index) {
    index = await getJSON('index.json');
    index.pageById = new Map(index.pages.map((p) => [p.id, p]));
    index.collById = new Map(index.collections.map((c) => [c.id, c]));
  }
  return index;
}
export const getIndex = () => index;

export async function loadPage(id) {
  if (!pageCache.has(id)) pageCache.set(id, getJSON(`pages/${id}.json`).catch((e) => { pageCache.delete(id); throw e; }));
  return pageCache.get(id);
}

export function loadCards() {
  if (!cardsP) cardsP = getJSON('cards.json').catch((e) => { cardsP = null; throw e; });
  return cardsP;
}

export function loadSearch() {
  if (!searchP) {
    searchP = getJSON('search.json')
      .then((list) => list.map((d) => ({ ...d, lower: d.text.toLowerCase() })))
      .catch((e) => { searchP = null; throw e; });
  }
  return searchP;
}

export function loadQuizBank() {
  if (!quizBankP) {
    quizBankP = getJSON('quiz-bank.json')
      .then((d) => (d && typeof d === 'object' ? d : { pages: {} }))
      .catch(() => ({ pages: {} }));
  }
  return quizBankP;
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
