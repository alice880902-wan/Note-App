// Service Worker：離線也能閱讀（僅快取加密後的 .enc 密文檔）
//  - 升級至 notes-v3：啟用時自動刪除舊版（notes-v2 等）可能殘留的明文快取
//  - 筆記密文資料（data/*.enc，不含圖片）：網路優先，失敗時用快取 → 永遠拿到最新同步內容
//  - 筆記密文圖片（data/img/*.enc）：stale-while-revalidate
//  - 帶 ?t= 的更新檢查請求：直接走網路，避免快取無限膨脹
//  - Google 字型：快取優先
//  - 其他檔案（程式、靜態資源）：stale-while-revalidate
const CACHE = 'notes-v3';

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', './index.html', './manifest.webmanifest', './icon.svg'])));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === location.origin;
  const isFont = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (!sameOrigin && !isFont) return;

  // 忽略版本檢查的 cache-busting 請求（避免寫入無限筆快取）
  if (sameOrigin && url.searchParams.has('t')) return;

  // 舊明文路徑不快取，直接交由網路回傳 404
  if (sameOrigin && url.pathname.includes('/data/') && !url.pathname.endsWith('.enc')) return;

  if (isFont) {
    e.respondWith(cacheFirst(req));
  } else if (sameOrigin && url.pathname.includes('/data/img/') && url.pathname.endsWith('.enc')) {
    e.respondWith(staleWhileRevalidate(req));
  } else if (sameOrigin && url.pathname.includes('/data/') && url.pathname.endsWith('.enc')) {
    e.respondWith(networkFirst(req));
  } else if (req.mode === 'navigate') {
    e.respondWith(networkFirst(req, './index.html'));
  } else {
    e.respondWith(staleWhileRevalidate(req));
  }
});

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
  return res;
}

async function networkFirst(req, fallback) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(req, { ignoreSearch: true }) || (fallback && await cache.match(fallback));
    return hit || Response.error();
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  const net = fetch(req).then((res) => {
    if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
    return res;
  }).catch(() => hit);
  return hit || net;
}
