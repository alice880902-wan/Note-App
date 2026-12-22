// 資料載入與複習進度（存在 localStorage）

const BASE = import.meta.env.BASE_URL || './';
export const dataUrl = (p) => `${BASE}data/${p}`;
export { BASE };

let index = null;
const pageCache = new Map();
let cardsP = null;
let searchP = null;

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

// ---------- 雲端同步 hook ----------
let cloudHooks = { onSrsSave: null, onReadsSave: null };
export function setCloudHooks(h) { cloudHooks = { ...cloudHooks, ...h }; }

// ---------- 間隔重複（Leitner 盒） ----------
const KEY = 'srs-v1';
const DAY = 864e5;
const INTERVALS = [0, 1, 3, 7, 16, 35, 75]; // 盒子 0..6 對應的天數

let srs = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })();
const save = (push = true) => {
  localStorage.setItem(KEY, JSON.stringify(srs));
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
  localStorage.setItem(READS_KEY, JSON.stringify(reads));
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

// ---------- 偏好設定 ----------
export const prefs = {
  get(k, d) { try { const v = localStorage.getItem(`pref:${k}`); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem(`pref:${k}`, JSON.stringify(v)); },
};
