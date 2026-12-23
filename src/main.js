import './style.css';
import { config } from './config.js';
import { blocks as renderBlocks, esc, icon, rt, setRenderContext } from './render.js';
import { headings, highlights, plain, walk, isColored } from './lib/extract.js';
import {
  BASE, cardState, exportSrs, getAllReads, getAllSrs, getRead, getReadStatus, getRecentReads,
  gradeCard, importSrs, isDue, isNew, loadCards, loadIndex, loadPage, loadSearch,
  mergeReadsCloud, mergeSrsCloud, prefs, readCounts, replaceReads, resetSrs,
  setCloudHooks, setReadStatus, srsStats,
} from './store.js';
import { initAuth, pushReadsCloud, pushSrsCloud, signInGoogle, signOutGoogle, subscribeUserSync } from './firebase.js';
import { buildQuiz } from './lib/quiz.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $('#view');
const SUMMARY_PROP = /結論|重點|摘要|summary|takeaway/i;
const IMPORTANCE_PROP = /重要/;

let idx = null;
let cards = [];
let cleanup = [];
let currentUser = null;
let unsubSync = null;
let authReady = false;
let appLoaded = false;
let listenersBound = false;

const ALLOW_SET = new Set((config.authorizedEmails || []).map((e) => e.trim().toLowerCase()));
const isAuthorizedUser = (user) => !!user?.email && ALLOW_SET.has(user.email.trim().toLowerCase());

// ---------- 工具 ----------
const rtf = new Intl.RelativeTimeFormat('zh-TW', { numeric: 'auto' });
function ago(iso) {
  if (!iso) return '';
  const diff = (new Date(iso) - Date.now()) / 1000;
  const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [u, s] of units) if (Math.abs(diff) >= s) return rtf.format(Math.round(diff / s), u);
  return '剛剛';
}
const emojiOf = (o, fb = '📄') => (o?.icon?.emoji ? esc(o.icon.emoji) : o?.icon?.url ? `<img src="${esc(o.icon.url)}" width="20" height="20" alt="" style="vertical-align:-4px;border-radius:4px">` : fb);
const tag = (o) => `<span class="tag t-${esc(o.color || 'gray')}">${esc(o.name)}</span>`;
const summaryOf = (p) => Object.entries(p.props || {}).find(([k, v]) => v.type === 'rich_text' && SUMMARY_PROP.test(k))?.[1].value;
const importanceOf = (p) => Object.entries(p.props || {}).find(([k, v]) => v.type === 'select' && IMPORTANCE_PROP.test(k))?.[1].value;
const pagesIn = (cid) => idx.pages.filter((p) => p.cid === cid);
const cardsIn = (pred) => cards.filter(pred);
const dueCount = (list) => list.filter((c) => isDue(c.id)).length;
function setTitle(t) { document.title = t ? `${t} · ${config.appName}` : `${config.appName} · Notion Notes`; }
function toast(msg, action) {
  $('.toast')?.remove();
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('button').onclick = () => { action.run(); el.remove(); };
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

// ---------- 主題 ----------
function currentTheme() {
  const t = document.documentElement.dataset.theme;
  if (t) return t;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function setTheme(t) {
  if (t === 'system') { delete document.documentElement.dataset.theme; localStorage.removeItem('theme'); }
  else { document.documentElement.dataset.theme = t; localStorage.setItem('theme', t); }
  renderChrome();
}
const toggleTheme = () => setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
function applyFontSize() { document.documentElement.style.fontSize = prefs.get('font', 'md') === 'lg' ? '112.5%' : ''; $('#app').dataset.font = prefs.get('font', 'md'); }

// ---------- 外框：側欄 / 頂欄 / 分頁列 ----------
function route() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = h.split('?');
  return { path, parts: path.split('/').filter(Boolean), q: new URLSearchParams(qs || '') };
}

let chromeState = { title: null, back: null };
function renderChrome(title, back) {
  if (title === undefined) ({ title, back } = chromeState);
  chromeState = { title: title ?? null, back: back ?? null };
  const r = route();
  const sec = r.parts[0] || '';
  const st = srsStats(cards);
  const totalDue = st.due + Math.min(st.fresh, config.newCardsPerSession);
  const roots = idx?.roots || [];

  $('#sidebar').innerHTML = `
    <a class="brand" href="#/"><img class="brand-mark" src="${BASE}icon.svg" alt="GU" /><span>${esc(roots[0]?.title || config.appName)}<small>Notion 筆記同步</small></span></a>
    <a class="side-search" href="#/search" id="side-search">${icon('search')}<span>搜尋筆記</span><kbd>/</kbd></a>
    <a class="nav-item ${sec === '' ? 'active' : ''}" href="#/">${icon('home')}首頁</a>
    <a class="nav-item ${sec === 'review' ? 'active' : ''}" href="#/review">${icon('cards')}閃卡測驗</a>
    <div class="nav-label">分類</div>
    <nav class="nav-tree" id="nav-tree" aria-label="筆記分類">
      ${renderNavTree(sec, r.parts[1])}
    </nav>
    <div class="side-foot">
      <span title="${idx ? new Date(idx.syncedAt).toLocaleString('zh-TW') : ''}">${idx ? `同步於 ${ago(idx.syncedAt)}` : ''}</span>
      <span style="display:flex;gap:2px">
        <button class="icon-btn" id="theme-btn" aria-label="切換深淺色">${icon(currentTheme() === 'dark' ? 'sun' : 'moon')}</button>
        <a class="icon-btn" href="#/settings" aria-label="設定">${icon('gear')}</a>
      </span>
    </div>`;
  $('#theme-btn').onclick = toggleTheme;
  bindNavTree();

  const isTabRoot = ['', 'search', 'review', 'settings'].includes(sec) && r.parts.length <= 1;
  $('#topbar').innerHTML = `
    ${!isTabRoot ? `<button class="icon-btn" id="back-btn" aria-label="返回">${icon('back')}</button>` : '<span style="width:36px"></span>'}
    <div class="topbar-title">${esc(title || (sec === '' ? (roots[0]?.title || config.appName) : ''))}</div>
    <button class="icon-btn" id="theme-btn-m" aria-label="切換深淺色">${icon(currentTheme() === 'dark' ? 'sun' : 'moon')}</button>`;
  $('#theme-btn-m').onclick = toggleTheme;
  const bb = $('#back-btn');
  if (bb) bb.onclick = () => (back ? (location.hash = back) : history.length > 1 ? history.back() : (location.hash = '#/'));

  const tabs = [['', 'home', '首頁'], ['search', 'search', '搜尋'], ['review', 'cards', '測驗'], ['settings', 'gear', '設定']];
  $('#tabbar').innerHTML = tabs.map(([k, ic, label]) => {
    const active = sec === k || (k === '' && (sec === 'c' || sec === 'p'));
    return `<a class="tab ${active ? 'active' : ''}" href="#/${k}">${icon(ic)}<span>${label}</span></a>`;
  }).join('');
}

const CATEGORY_PROP = /^category$|分類/i;
function groupPropOf(c) {
  if (!c) return null;
  if (/surgical technique/i.test(c.title || '')) {
    const sp = (c.schema || []).find((s) => /手術類型/.test(s.name));
    if (sp) return sp.name;
    return '手術類型';
  }
  const cp = (c.schema || []).find((s) => CATEGORY_PROP.test(s.name));
  if (cp) return cp.name;
  return null;
}
function propValName(p, propName) {
  if (!propName) return null;
  const v = p?.props?.[propName]?.value;
  if (!v) return null;
  if (Array.isArray(v)) return v[0]?.name || null;
  return typeof v === 'object' ? v.name : String(v);
}
function categoryOf(p) {
  const c = idx?.collById.get(p?.cid);
  const gp = groupPropOf(c);
  if (gp) {
    const val = propValName(p, gp);
    if (val) return val;
  }
  const entry = Object.entries(p.props || {}).find(([k, v]) => CATEGORY_PROP.test(k) && v?.value);
  if (!entry) return null;
  const v = entry[1].value;
  if (Array.isArray(v)) return v[0]?.name || null;
  return typeof v === 'object' ? v.name : String(v);
}

function renderNavTree(sec, activeId) {
  const open = prefs.get('navOpen', {});
  const curPage = sec === 'p' ? idx?.pageById.get(activeId) : null;
  const curCid = sec === 'c' ? activeId : curPage?.cid;
  const activeCatParam = sec === 'c' ? route().q.get('cat') : null;
  const curColl = curCid ? idx?.collById.get(curCid) : null;
  const curGp = groupPropOf(curColl);
  const curCat = curPage ? (propValName(curPage, curGp) || '未分類') : activeCatParam;

  return (idx?.collections || []).map((c) => {
    const ps = pagesIn(c.id);
    const isActiveColl = sec === 'c' && activeId === c.id && !activeCatParam;
    const isCollOpen = open[`c:${c.id}`] ?? (curCid === c.id);
    const gp = groupPropOf(c);

    // 依 Category（或 Surgical technique 的 手術類型）分組，只到第二層
    const hasCat = gp && ps.some((p) => propValName(p, gp));
    if (!hasCat) {
      return `
        <div class="nav-group">
          <div class="nav-group-head ${isActiveColl ? 'active' : curCid === c.id ? 'has-active' : ''}">
            <span class="nav-caret-spacer"></span>
            <a class="nav-group-link" href="#/c/${c.id}">
              <span class="emoji">${emojiOf(c, '🗂️')}</span>
              <span class="nav-group-title">${esc(c.title)}</span>
              <span class="count">${ps.length}</span>
            </a>
          </div>
        </div>`;
    }

    const groups = new Map();
    for (const p of ps) {
      const cat = propValName(p, gp) || '未分類';
      groups.set(cat, (groups.get(cat) || 0) + 1);
    }
    const childrenHtml = [...groups.entries()].map(([cat, count]) => {
      const isCatActive = curCid === c.id && curCat === cat;
      return `<a class="nav-leaf ${isCatActive ? 'active' : ''}" href="#/c/${c.id}?cat=${encodeURIComponent(cat)}" title="${esc(cat)}"><span class="nav-cat-name">${esc(cat)}</span><span class="count">${count}</span></a>`;
    }).join('');

    return `
      <div class="nav-group ${isCollOpen ? 'open' : ''}">
        <div class="nav-group-head ${isActiveColl ? 'active' : curCid === c.id ? 'has-active' : ''}">
          <button type="button" class="nav-caret-btn" data-toggle="c:${esc(c.id)}" aria-label="展開或收合 ${esc(c.title)}" aria-expanded="${isCollOpen}">
            <span class="nav-caret">${icon('chev')}</span>
          </button>
          <a class="nav-group-link" href="#/c/${c.id}">
            <span class="emoji">${emojiOf(c, '🗂️')}</span>
            <span class="nav-group-title">${esc(c.title)}</span>
            <span class="count">${ps.length}</span>
          </a>
        </div>
        <div class="nav-children">${childrenHtml}</div>
      </div>`;
  }).join('');
}

function bindNavTree() {
  const tree = $('#nav-tree');
  if (!tree) return;
  tree.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-toggle]');
    if (!btn) return;
    e.preventDefault();
    const key = btn.dataset.toggle;
    const container = btn.closest('.nav-group, .nav-sub');
    const nowOpen = !container.classList.contains('open');
    container.classList.toggle('open', nowOpen);
    btn.setAttribute('aria-expanded', String(nowOpen));
    const open = prefs.get('navOpen', {});
    open[key] = nowOpen;
    prefs.set('navOpen', open);
  });
}

const READ_LABELS = { unread: '未讀', reading: '閱讀中', done: '已讀完' };
const readBadgeHtml = (pid) => {
  const st = getReadStatus(pid);
  return `<span class="read-badge ${st}">${READ_LABELS[st]}</span>`;
};
const readBarHtml = (pages) => {
  const rc = readCounts(pages);
  return `<div class="read-bar"><i class="done" style="width:${rc.pct}%"></i><i class="reading" style="width:${rc.readingPct}%"></i></div>`;
};
const readText = (pages) => {
  const rc = readCounts(pages);
  return `已讀 ${rc.done} / ${rc.total} · 閱讀中 ${rc.reading} · ${rc.pct}%`;
};

// ---------- 首頁 ----------
function homeView() {
  setTitle('');
  const rc = readCounts(idx.pages);
  const recent = [...idx.pages].sort((a, b) => b.lastEdited.localeCompare(a.lastEdited)).slice(0, 8);
  const root = idx.roots[0];
  const hour = new Date().getHours();
  const hello = hour < 11 ? '早安' : hour < 18 ? '午安' : '晚安';
  const rr = getRecentReads(6).map((x) => ({ ...x, p: idx.pageById.get(x.pid) })).filter((x) => x.p);

  view.innerHTML = `
  <div class="home">
    <section class="hero">
      <div>
        <div class="eyebrow">${hello} · ${new Date().toLocaleDateString('zh-TW', { month: 'long', day: 'numeric', weekday: 'long' })}</div>
        <h1 class="h-display">${emojiOf(root, '')} ${esc(root?.title || config.appName)}</h1>
        <p class="lede">${readText(idx.pages)}</p>
      </div>
      <div class="review-cta" style="cursor:default">
        <span class="big">${rc.pct}%</span>
        <span class="lbl" style="flex:1">
          <b>閱讀進度</b>已讀 ${rc.done} / ${rc.total} · 閱讀中 ${rc.reading}
          ${readBarHtml(idx.pages)}
        </span>
      </div>
    </section>

    <div class="section-head"><h2>分類</h2></div>
    <div class="coll-grid">
      ${idx.collections.map((c) => {
        const ps = pagesIn(c.id);
        return `<a class="card coll-card" href="#/c/${c.id}">
          <span class="emoji">${emojiOf(c, '🗂️')}</span>
          <h3>${esc(c.title)}</h3>
          <div class="peek">${esc(ps.slice(0, 4).map((p) => p.title).join('、'))}</div>
          <div class="meta"><span>${readText(ps)}</span></div>
          ${readBarHtml(ps)}
        </a>`;
      }).join('')}
    </div>

    <div class="section-head"><h2>最近閱讀</h2>${currentUser ? '<span class="muted" style="font-size:13px">已同步至 Google 帳號</span>' : '<a href="#/settings">登入 Google 同步</a>'}</div>
    ${rr.length ? `
    <div class="list">
      ${rr.map(({ p, status, updatedAt }) => `<a class="list-row" href="#/p/${p.id}"><span class="emoji">${emojiOf(p)}</span><span class="t">${esc(p.title)}</span><span class="read-badge ${status}">${READ_LABELS[status]}</span><span class="when">${ago(new Date(updatedAt).toISOString())}</span></a>`).join('')}
    </div>` : `<div class="card" style="padding:20px;text-align:center;color:var(--ink-3);font-size:14px">目前還沒有閱讀紀錄，打開筆記並切換「閱讀中 / 已讀完」就會自動記錄。</div>`}

    <div class="section-head"><h2>最近更新</h2><span class="muted" style="font-size:13px">同步於 ${ago(idx.syncedAt)}</span></div>
    <div class="list">
      ${recent.map((p) => `<a class="list-row" href="#/p/${p.id}"><span class="emoji">${emojiOf(p)}</span><span class="t">${esc(p.title)}</span><span class="tag">${esc(idx.collById.get(p.cid)?.title || '')}</span><span class="when">${ago(p.lastEdited)}</span></a>`).join('')}
    </div>
  </div>`;
  renderChrome();
}

// ---------- 分類（資料庫） ----------
function collectionView(cid, catParam = null) {
  const c = idx.collById.get(cid);
  if (!c) return notFound();
  setTitle(c.title);
  const ps = pagesIn(cid);
  const state = prefs.get(`coll:${cid}`, { sort: 'default', filters: {}, q: '' });
  state.q = '';
  if (catParam !== null) {
    const gp = groupPropOf(c) || 'Category';
    state.filters = { [gp]: catParam === '未分類' ? '' : catParam };
  }

  // 可篩選的欄位：實際有被使用的 select / multi_select 選項
  const groups = c.schema
    .filter((s) => s.type === 'select' || s.type === 'multi_select' || s.type === 'status')
    .map((s) => {
      const used = new Map();
      ps.forEach((p) => {
        const v = p.props[s.name]?.value;
        (Array.isArray(v) ? v : v ? [v] : []).forEach((o) => used.set(o.name, (used.get(o.name) || 0) + 1));
      });
      const options = s.options.filter((o) => used.has(o.name)).map((o) => ({ ...o, n: used.get(o.name) }));
      return { name: s.name, options };
    })
    .filter((g) => g.options.length > 1);

  const rCounts = readCounts(ps);
  view.innerHTML = `
    <div class="coll-head">
      <div class="crumbs"><a href="#/">首頁</a>${icon('chev')}<span>${esc(c.parent || '')}</span></div>
      <h1 class="h-display">${emojiOf(c, '🗂️')} ${esc(c.title)}</h1>
      ${c.description ? `<p class="lede">${esc(c.description)}</p>` : ''}
      <div class="coll-progress">
        <div class="meta"><span>${readText(ps)}</span><span class="pct">${rCounts.pct}%</span></div>
        ${readBarHtml(ps)}
      </div>
      <div class="toolbar">
        <label class="filter-input">${icon('search')}<input id="coll-q" placeholder="在「${esc(c.title)}」中篩選…" autocomplete="off"></label>
        <select class="select" id="coll-sort" aria-label="排序">
          <option value="default">Notion 順序</option>
          <option value="edited">最近更新</option>
          <option value="title">名稱</option>
          ${ps.some(importanceOf) ? '<option value="imp">重要度</option>' : ''}
        </select>
        <a class="btn primary" href="#/quiz/c/${cid}">📝 章節出題測驗</a>
      </div>
      <div class="filter-group">
        <div class="lbl">閱讀進度</div>
        <div class="chips" data-g="__read">
          <button class="chip" data-v="">全部</button>
          <button class="chip" data-v="unread">未讀 <span class="muted">${rCounts.unread}</span></button>
          <button class="chip" data-v="reading">閱讀中 <span class="muted">${rCounts.reading}</span></button>
          <button class="chip" data-v="done">已讀完 <span class="muted">${rCounts.done}</span></button>
        </div>
      </div>
      ${groups.map((g) => `
        <div class="filter-group">
          <div class="lbl">${esc(g.name)}</div>
          <div class="chips" data-g="${esc(g.name)}">
            <button class="chip" data-v="">全部</button>
            ${g.options.map((o) => `<button class="chip" data-v="${esc(o.name)}">${esc(o.name)} <span class="muted">${o.n}</span></button>`).join('')}
          </div>
        </div>`).join('')}
    </div>
    <div class="page-grid" id="grid"></div>`;
  renderChrome(c.title, '#/');

  const grid = $('#grid');
  const sortSel = $('#coll-sort');
  sortSel.value = state.sort;
  const impRank = { red: 0, orange: 1, yellow: 2, green: 3 };

  function draw() {
    let list = ps.filter((p) => Object.entries(state.filters).every(([g, v]) => {
      if (!v) return true;
      if (g === '__read') return getReadStatus(p.id) === v;
      const pv = p.props[g]?.value;
      return Array.isArray(pv) ? pv.some((o) => o.name === v) : pv?.name === v;
    }));
    if (state.q) {
      const q = state.q.toLowerCase();
      list = list.filter((p) => [p.title, summaryOf(p) || '', ...(p.toc || [])].join(' ').toLowerCase().includes(q));
    }
    if (state.sort === 'edited') list.sort((a, b) => b.lastEdited.localeCompare(a.lastEdited));
    if (state.sort === 'title') list.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant'));
    if (state.sort === 'imp') list.sort((a, b) => (impRank[importanceOf(a)?.color] ?? 9) - (impRank[importanceOf(b)?.color] ?? 9));

    $$('.chips').forEach((row) => $$('.chip', row).forEach((ch) => ch.classList.toggle('on', (state.filters[row.dataset.g] || '') === ch.dataset.v)));
    grid.innerHTML = list.length ? list.map(pageCard).join('') : '<div class="empty"><div class="big">🔍</div>沒有符合條件的筆記</div>';
  }

  $$('.chips').forEach((row) => {
    let isDown = false;
    let dragged = false;
    let startX = 0;
    let startScroll = 0;

    row.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      isDown = true;
      dragged = false;
      startX = e.pageX;
      startScroll = row.scrollLeft;
    });
    const onMove = (e) => {
      if (!isDown) return;
      const dx = e.pageX - startX;
      if (Math.abs(dx) > 4) {
        dragged = true;
        row.classList.add('dragging');
        row.scrollLeft = startScroll - dx;
      }
    };
    const onUp = () => {
      if (!isDown) return;
      isDown = false;
      row.classList.remove('dragging');
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    cleanup.push(() => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    });

    row.addEventListener('wheel', (e) => {
      if (row.scrollWidth <= row.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        row.scrollLeft += e.deltaY;
      }
    }, { passive: false });

    row.addEventListener('click', (e) => {
      if (dragged) { dragged = false; return; }
      const ch = e.target.closest('.chip');
      if (!ch) return;
      state.filters[row.dataset.g] = ch.dataset.v;
      prefs.set(`coll:${cid}`, state);
      draw();
    });
  });
  sortSel.onchange = () => { state.sort = sortSel.value; prefs.set(`coll:${cid}`, state); draw(); };
  $('#coll-q').oninput = (e) => { state.q = e.target.value.trim(); draw(); };
  draw();
}

function pageCard(p) {
  const c = idx.collById.get(p.cid);
  const summary = summaryOf(p);
  const imp = importanceOf(p);
  const tagProps = (c?.schema || []).filter((s) => ['select', 'multi_select', 'status'].includes(s.type) && !IMPORTANCE_PROP.test(s.name));
  const tags = tagProps.flatMap((s) => { const v = p.props[s.name]?.value; return Array.isArray(v) ? v : v ? [v] : []; }).slice(0, 4);
  return `<a class="card page-card" href="#/p/${p.id}">
    <h3>${imp ? `<span class="imp-dot" style="background:var(--c-${esc(imp.color)})" title="${esc(imp.name)}"></span>` : `<span>${emojiOf(p)}</span>`}<span>${esc(p.title)}</span></h3>
    ${tags.length ? `<div class="tags">${tags.map(tag).join('')}</div>` : ''}
    ${summary ? `<p class="summary">${esc(summary)}</p>` : p.toc?.length ? `<ul class="toc-peek">${p.toc.slice(0, 4).map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    <div class="foot">${readBadgeHtml(p.id)}${p.stats?.highlights ? `<span>✦ ${p.stats.highlights} 重點</span>` : ''}<span class="sp">${ago(p.lastEdited)}</span></div>
  </a>`;
}

// ---------- 筆記頁 ----------
async function pageView(pid, tab = 'read') {
  const p = idx.pageById.get(pid);
  if (!p) return notFound();
  const c = idx.collById.get(p.cid);
  setTitle(p.title);
  renderChrome(p.title, `#/c/${p.cid}`);
  view.innerHTML = `<div class="reader no-toc"><article>${'<div class="skeleton" style="width:40%"></div><div class="skeleton" style="height:34px;width:70%"></div>' + '<div class="skeleton"></div>'.repeat(8)}</article></div>`;

  let content;
  try { content = await loadPage(pid); } catch { return offline(); }
  if (route().parts[1] !== pid) return; // 已切換頁面
  const readSt = getReadStatus(pid);

  const toc = headings(content.blocks).filter((h) => h.level <= 2);
  const hl = highlights(content.blocks);
  const myCards = cardsIn((k) => k.pid === pid);
  const usedColors = new Set();
  walk(content.blocks, (b) => {
    (b.rt || []).forEach((r) => isColored(r) && usedColors.add(r.col));
    if (b.rows) b.rows.forEach((row) => row.forEach((cell) => cell.forEach((r) => isColored(r) && usedColors.add(r.col))));
  });
  const legend = Object.entries(config.colorLegend).filter(([k]) => usedColors.has(k));
  const parent = p.parent && idx.pageById.get(p.parent);

  const props = Object.entries(p.props).map(([k, v]) => {
    let val;
    if (v.type === 'select') val = tag(v.value);
    else if (v.type === 'multi_select') val = `<div class="tags">${v.value.map(tag).join('')}</div>`;
    else if (v.type === 'checkbox') val = v.value ? '✅' : '—';
    else if (v.type === 'date') val = esc(new Date(v.value).toLocaleDateString('zh-TW'));
    else if (v.type === 'url') val = `<a class="lnk" href="${esc(v.value)}" target="_blank" rel="noopener">${esc(v.value)}</a>`;
    else val = esc(v.value);
    const isSum = v.type === 'rich_text' && SUMMARY_PROP.test(k);
    return `<dt>${esc(k)}</dt><dd${isSum ? ' class="conclusion"' : ''}>${val}</dd>`;
  }).join('');

  const focus = prefs.get('focus', false);
  view.innerHTML = `
  <div class="reader ${toc.length > 2 ? '' : 'no-toc'} ${focus ? 'focus-mode' : ''}" id="reader">
    <article>
      <div class="crumbs"><a href="#/">首頁</a>${icon('chev')}<a href="#/c/${p.cid}">${esc(c?.title || '')}</a>${parent ? `${icon('chev')}<a href="#/p/${parent.id}">${esc(parent.title)}</a>` : ''}</div>
      <h1 class="page-title">${p.icon ? `<span class="emoji">${emojiOf(p)}</span>` : ''}${esc(p.title)}</h1>
      ${props ? `<dl class="prop-table">${props}</dl>` : ''}
      <div class="page-meta"><span>更新於 ${ago(p.lastEdited)}</span><a href="${esc(p.notion)}" target="_blank" rel="noopener">${icon('ext')}在 Notion 開啟</a></div>
      <div class="segmented read-seg" id="read-seg" role="group" aria-label="閱讀進度">
        ${['unread', 'reading', 'done'].map((st) => `<button data-st="${st}" class="${readSt === st ? 'on' : ''}">${READ_LABELS[st]}</button>`).join('')}
      </div>

      <div class="reader-bar">
        <div class="segmented" role="tablist">
          <button data-tab="read" class="${tab === 'read' ? 'on' : ''}">全文</button>
          <button data-tab="hl" class="${tab === 'hl' ? 'on' : ''}">重點 <span class="n">${hl.reduce((n, s) => n + s.items.length, 0)}</span></button>
          <button data-tab="cards" class="${tab === 'cards' ? 'on' : ''}">閃卡 <span class="n">${myCards.length}</span></button>
          <button data-tab="quiz" class="${tab === 'quiz' ? 'on' : ''}">測驗</button>
        </div>
        <span class="sp"></span>
        ${tab === 'read' ? `<label class="switch" title="淡化一般文字，只留粗體與顏色標記"><input type="checkbox" id="focus-sw" ${focus ? 'checked' : ''}>重點模式</label>` : ''}
      </div>
      ${legend.length && (tab === 'read' || tab === 'hl') ? `<div class="legend">${legend.map(([k, v]) => `<span><i class="b-${k}" style="background:var(--c-${k})"></i>${esc(v)}</span>`).join('')}</div>` : ''}

      <div id="tab-body"></div>
    </article>
    ${toc.length > 2 ? `<aside class="toc-rail"><div class="toc-title">目錄</div>${tocHtml(toc)}</aside>` : ''}
  </div>
  ${toc.length > 2 && tab === 'read' ? `<button class="fab" id="toc-fab" aria-label="目錄">${icon('list')}</button>` : ''}`;

  const body = $('#tab-body');
  if (tab === 'read') body.innerHTML = `<div class="prose">${renderBlocks(content.blocks)}</div>`;
  if (tab === 'hl') body.innerHTML = highlightsHtml(hl);
  if (tab === 'cards') body.innerHTML = cardListHtml(myCards, pid);
  if (tab === 'quiz') renderQuizWidget(body, [{ page: p, blocks: content.blocks }], { backHref: `#/p/${pid}` });

  $('#read-seg').onclick = (e) => {
    const b = e.target.closest('button[data-st]');
    if (!b) return;
    const st = b.dataset.st;
    setReadStatus(pid, st);
    $$('#read-seg button').forEach((x) => x.classList.toggle('on', x.dataset.st === st));
    toast(`已標記為「${READ_LABELS[st]}」${currentUser ? '（已同步）' : ''}`);
  };

  $$('.reader-bar .segmented button').forEach((b) => b.onclick = () => {
    location.replace(`#/p/${pid}${b.dataset.tab === 'read' ? '' : `/${b.dataset.tab}`}`);
  });
  const sw = $('#focus-sw');
  if (sw) sw.onchange = () => { prefs.set('focus', sw.checked); $('#reader').classList.toggle('focus-mode', sw.checked); };
  const fab = $('#toc-fab');
  if (fab) fab.onclick = () => openSheet(`<h3>目錄</h3>${tocHtml(toc)}`);

  // 點目錄/重點跳到對應段落（重點頁會先切回全文）
  view.addEventListener('click', onAnchorClick);
  cleanup.push(() => view.removeEventListener('click', onAnchorClick));
  function onAnchorClick(e) {
    const a = e.target.closest('a[data-jump]');
    if (!a) return;
    e.preventDefault();
    const id = a.dataset.jump;
    if (tab !== 'read') { sessionStorage.setItem('jump', id); location.replace(`#/p/${pid}`); return; }
    jumpTo(id);
  }
  const pending = sessionStorage.getItem('jump');
  if (pending && tab === 'read') { sessionStorage.removeItem('jump'); requestAnimationFrame(() => jumpTo(pending)); }
  if (tab === 'read' && toc.length > 2) scrollSpy();
}

function jumpTo(id) {
  const el = document.getElementById(`b-${id}`);
  if (!el) return;
  closeSheet();
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  el.animate([{ backgroundColor: 'var(--accent-soft)' }, { backgroundColor: 'transparent' }], { duration: 1600, easing: 'ease-out' });
}

const tocHtml = (toc) => `<nav><ul class="toc">${toc.map((h) => `<li><a href="#" data-jump="${h.id}" data-toc="${h.id}" class="l${h.level + 1}">${esc(h.text)}</a></li>`).join('')}</ul></nav>`;

function scrollSpy() {
  const heads = $$('.prose h2, .prose h3');
  const links = new Map($$('.toc-rail [data-toc]').map((a) => [a.dataset.toc, a]));
  const io = new IntersectionObserver((entries) => {
    const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (!vis) return;
    const id = vis.target.id.slice(2);
    if (!links.has(id)) return;
    links.forEach((a) => a.classList.remove('active'));
    links.get(id).classList.add('active');
  }, { rootMargin: '-80px 0px -70% 0px' });
  heads.forEach((h) => io.observe(h));
  cleanup.push(() => io.disconnect());
}

function highlightsHtml(sections) {
  if (!sections.length) return '<div class="empty"><div class="big">✦</div>這篇筆記沒有顏色標記或 callout。<br>在 Notion 用顏色標示重點文字，這裡就會自動整理出來。</div>';
  return `<div class="hl-view">${sections.map((s) => {
    const items = s.items.map((it) => `
      <div class="hl-item">
        <div class="k">${it.label ? esc(it.label) : it.parent ? esc(it.parent) : '<span class="muted">—</span>'}${it.label && it.parent ? `<small>${esc(it.parent)}</small>` : ''}</div>
        <div class="v">${it.spans.map((sp) => `<span class="hl-chip c-${esc(sp.col)}">${esc(sp.t.replace(/^[\s，、。；：]+|[\s，、。；：]+$/g, ''))}</span>`).join('')}</div>
      </div>`).join('');
    const callouts = s.callouts.map((co) => `<div class="hl-callout">${co.icon?.emoji ? esc(co.icon.emoji) : co.type === 'quote' ? '❝' : '💡'}<div>${rt(co.rt)}</div></div>`).join('');
    const level1 = s.level === 1 && !items && !callouts;
    return `<section class="${level1 ? 'hl-section lvl1' : 'card hl-section'}">
      ${s.heading ? `<h3><a href="#" data-jump="${s.id}">${esc(s.heading)}</a><span class="n">${s.items.length || ''}</span></h3>` : ''}
      ${callouts}<div class="hl-items">${items}</div>
    </section>`;
  }).join('')}</div>`;
}

function cardListHtml(list, pid) {
  if (!list.length) return '<div class="empty"><div class="big">▣</div>這篇筆記還沒有可產生閃卡的內容。<br>使用 Toggle，或「<b>粗體標籤：</b>內容」的條列格式，就會自動變成閃卡。</div>';
  const due = dueCount(list);
  return `
    <div class="card" style="padding:16px 18px;display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:16px">
      <div style="flex:1;min-width:180px"><b>${list.length} 張閃卡</b><div class="muted" style="font-size:13px">已熟記 ${list.filter((c) => (cardState(c.id)?.box || 0) >= 3).length} / ${list.length} 張</div></div>
      <a class="btn primary" href="#/review/p/${pid}">${icon('cards')}開始測驗</a>
    </div>
    <div class="prose">${list.map((c) => `
      <details class="toggle" style="padding:8px 0;border-bottom:1px solid var(--line-soft)">
        <summary><span>${c.ctx.length ? `<span class="muted" style="font-size:13px">${esc(c.ctx.join(' › '))} › </span>` : ''}<strong>${rt(c.front)}</strong></span></summary>
        <div class="tg-body">${renderBlocks(c.back)}</div>
      </details>`).join('')}
    </div>`;
}

// ---------- 閃卡測驗 ----------
function reviewHome() {
  setTitle('閃卡測驗');
  renderChrome('閃卡測驗');
  const groups = idx.collections.map((c) => {
    const pages = pagesIn(c.id)
      .map((p) => ({ p, list: cardsIn((k) => k.pid === p.id) }))
      .filter((x) => x.list.length > 0);
    return { c, pages };
  }).filter((g) => g.pages.length > 0);

  view.innerHTML = `
    <div class="review">
      <div class="eyebrow">自選章節</div>
      <h1 class="h-display">閃卡測驗</h1>
      <p class="lede">點選想練習的章節，直接開始隨機閃卡測驗。</p>
      ${groups.length ? groups.map(({ c, pages }) => `
        <div class="section-head" style="margin-top:28px">
          <h2>${emojiOf(c, '🗂️')} ${esc(c.title)}</h2>
          <a href="#/review/c/${c.id}">全部測驗</a>
        </div>
        <div class="scope-list">
          ${pages.map(({ p, list }) => {
            const cat = categoryOf(p);
            const learned = list.filter((k) => (cardState(k.id)?.box || 0) >= 3).length;
            return `<a class="card scope" href="#/review/p/${p.id}">
              <span class="emoji">${emojiOf(p)}</span>
              <span style="min-width:0"><div class="t">${esc(p.title)}</div><div class="s">${cat ? `${esc(cat)} · ` : ''}已熟記 ${learned} / ${list.length}</div></span>
              <span class="due"><b>${list.length}</b><small>張</small></span>
            </a>`;
          }).join('')}
        </div>`).join('')
      : '<div class="empty"><div class="big">▣</div>目前還沒有可用的閃卡</div>'}
    </div>`;
}

function reviewSession(scope, id) {
  let pool; let title;
  if (scope === 'c') { pool = cardsIn((k) => idx.pageById.get(k.pid)?.cid === id); title = idx.collById.get(id)?.title; }
  else if (scope === 'p') { pool = cardsIn((k) => k.pid === id); title = idx.pageById.get(id)?.title; }
  else { pool = cards; title = '全部閃卡'; }
  setTitle(`測驗 · ${title}`);
  renderChrome(title, scope === 'p' ? `#/p/${id}/cards` : '#/review');

  const build = () => shuffle([...pool]);
  let queue = build();
  let total = queue.length;
  let done = 0;
  const tally = [0, 0, 0];
  let flipped = false;

  const draw = () => {
    if (!queue.length) return finish();
    const c = queue[0];
    const p = idx.pageById.get(c.pid);
    flipped = false;
    const ctxHtml = `<div class="ctx"><b>${esc(p?.title || '')}</b>${c.ctx.map((x) => ` › ${esc(x)}`).join('')}</div>`;
    view.innerHTML = `
      <div class="review">
        <div class="review-top"><div class="progress"><i style="width:${total ? (done / total) * 100 : 0}%"></i></div><span class="review-count">${done} / ${total}</span>
          <a class="icon-btn" href="${scope === 'p' ? `#/p/${id}/cards` : '#/review'}" aria-label="結束">${icon('x')}</a></div>
        <div class="flash" id="flash" role="button" tabindex="0" aria-label="翻面">
          <div class="flash-inner">
            <div class="face front">${ctxHtml}<div class="front-text">${rt(c.front)}</div><div class="hint">${isNew(c.id) ? '新卡 · ' : ''}點一下翻面</div></div>
            <div class="face back">${ctxHtml}<div class="back-title">${rt(c.front)}</div><div class="prose">${renderBlocks(c.back)}</div>
              <div style="margin-top:auto;padding-top:14px"><a class="muted" style="font-size:12.5px" href="#/p/${c.pid}" data-jump-card="${c.id.split(':')[0]}">在筆記中查看 →</a></div></div>
          </div>
        </div>
        <div class="grade" id="grade" style="visibility:hidden">
          <button class="again" data-g="0">再一次<small>10 分鐘</small></button>
          <button class="hard" data-g="1">模糊<small>${nextLabel(c.id, 1)}</small></button>
          <button class="good" data-g="2">記得<small>${nextLabel(c.id, 2)}</small></button>
        </div>
        <div class="kbd-hint">空白鍵翻面 · 1 / 2 / 3 評分</div>
      </div>`;
    const flash = $('#flash');
    flash.onclick = (e) => { if (e.target.closest('a')) return; flip(); };
    $('#grade').onclick = (e) => { const b = e.target.closest('button'); if (b) grade(+b.dataset.g); };
    const jl = $('[data-jump-card]');
    jl.onclick = () => sessionStorage.setItem('jump', jl.dataset.jumpCard);
  };
  const flip = () => {
    flipped = !flipped;
    $('#flash').classList.toggle('flipped', flipped);
    if (flipped) $('#grade').style.visibility = 'visible';
  };
  const grade = (g) => {
    if (!flipped) return flip();
    const c = queue.shift();
    gradeCard(c.id, g);
    tally[g]++;
    if (g === 0) queue.splice(Math.min(queue.length, 4), 0, c); // 稍後再出現一次
    else done++;
    if (g === 0) total = Math.max(total, done + queue.length);
    draw();
  };
  const finish = () => {
    view.innerHTML = `
      <div class="review"><div class="card done-box">
        <div class="big">🎉</div>
        <h2 style="margin:8px 0 0">${total ? '完成這一輪了！' : '目前沒有到期的卡片'}</h2>
        <p class="muted">${total ? '記憶最好的時機是「快忘記時」，明天再回來吧。' : '可以用「加強練習」隨機複習所有卡片。'}</p>
        ${total ? `<div class="stat-row"><div><b>${tally[2]}</b>記得</div><div><b>${tally[1]}</b>模糊</div><div><b>${tally[0]}</b>再一次</div></div>` : ''}
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
          ${pool.length ? '<button class="btn" id="practice">加強練習（全部隨機）</button>' : ''}
          <a class="btn primary" href="${scope === 'p' ? `#/p/${id}` : '#/'}">${scope === 'p' ? '回到筆記' : '回首頁'}</a>
        </div>
      </div></div>`;
    const pr = $('#practice');
    if (pr) pr.onclick = () => { queue = build(true); total = queue.length; done = 0; tally.fill(0); draw(); };
    renderChrome(title, '#/review');
  };
  const onKey = (e) => {
    if (!$('#flash')) return;
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); }
    if (flipped && ['1', '2', '3'].includes(e.key)) grade(+e.key - 1);
  };
  document.addEventListener('keydown', onKey);
  cleanup.push(() => document.removeEventListener('keydown', onKey));
  draw();
}

function nextLabel(id, g) {
  const box = cardState(id)?.box || 0;
  const nb = g === 1 ? Math.max(1, box) : Math.min(6, box + 1);
  const d = [0, 1, 3, 7, 16, 35, 75][nb];
  return d >= 30 ? `${Math.round(d / 30)} 個月` : `${d} 天`;
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// ---------- 搜尋 ----------
function searchView(q0 = '') {
  setTitle('搜尋');
  renderChrome('搜尋');
  view.innerHTML = `
    <div class="search-page">
      <h1 class="sr-only">搜尋</h1>
      <label class="search-box">${icon('search')}<input id="q" type="search" placeholder="搜尋所有筆記內容…" value="${esc(q0)}" autocomplete="off" enterkeyhint="search"></label>
      <div class="results" id="results"><p class="muted" style="text-align:center;padding:30px 0">輸入關鍵字，可用空白分隔多個詞</p></div>
    </div>`;
  const input = $('#q');
  const out = $('#results');
  setTimeout(() => input.focus(), 50);
  let docs = null;
  loadSearch().then((d) => { docs = d; if (input.value) run(); }).catch(() => { out.innerHTML = '<p class="muted">無法載入搜尋資料</p>'; });

  let t;
  input.oninput = () => { clearTimeout(t); t = setTimeout(run, 120); };
  function run() {
    const q = input.value.trim();
    history.replaceState(null, '', `#/search${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    if (!docs) return;
    if (!q) { out.innerHTML = ''; return; }
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    const res = [];
    for (const d of docs) {
      if (!terms.every((tm) => d.lower.includes(tm))) continue;
      const p = idx.pageById.get(d.id);
      if (!p) continue;
      const tl = p.title.toLowerCase();
      let score = terms.reduce((s, tm) => s + (tl.includes(tm) ? 100 : 0) + Math.min(20, d.lower.split(tm).length - 1), 0);
      res.push({ d, p, score });
    }
    res.sort((a, b) => b.score - a.score);
    out.innerHTML = res.length
      ? `<p class="muted" style="font-size:13px;margin:0">找到 ${res.length} 篇</p>` + res.slice(0, 50).map(({ d, p }) => `
        <a class="card result" href="#/p/${p.id}">
          <div class="rt">${emojiOf(p)} ${mark(p.title, terms)}<span class="rc">${esc(idx.collById.get(p.cid)?.title || '')}</span></div>
          ${snippets(d.text, terms).map((s) => `<div class="snip">${s}</div>`).join('')}
        </a>`).join('')
      : '<div class="empty"><div class="big">🔍</div>找不到「' + esc(q) + '」</div>';
  }
}
function mark(text, terms) {
  let h = esc(text);
  for (const tm of terms) {
    const re = new RegExp(esc(tm).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    h = h.replace(re, (m) => `<mark>${m}</mark>`);
  }
  return h;
}
function snippets(text, terms) {
  const lines = text.split('\n');
  const out = [];
  for (const line of lines) {
    const l = line.toLowerCase();
    const tm = terms.find((x) => l.includes(x));
    if (!tm) continue;
    const at = l.indexOf(tm);
    const s = Math.max(0, at - 40);
    const snip = (s > 0 ? '…' : '') + line.slice(s, at + tm.length + 80) + (at + tm.length + 80 < line.length ? '…' : '');
    out.push(mark(snip, terms));
    if (out.length >= 2) break;
  }
  return out;
}

// ---------- 設定 ----------
function settingsView() {
  setTitle('設定');
  renderChrome('設定');
  const theme = localStorage.getItem('theme') || 'system';
  const font = prefs.get('font', 'md');
  const actionsUrl = `https://github.com/${config.repo}/actions/workflows/${config.workflowFile}`;
  view.innerHTML = `
    <div class="review">
      <h1 class="h-display">設定</h1>
      <div class="section-head" style="margin-top:20px"><h2>帳號與跨裝置同步</h2></div>
      <div class="card">
        ${currentUser ? `
        <div class="setting-row">
          <div style="display:flex;align-items:center;gap:12px;min-width:0">
            ${currentUser.photoURL ? `<img src="${esc(currentUser.photoURL)}" width="38" height="38" alt="" style="border-radius:50%;flex:none">` : ''}
            <div style="min-width:0"><div class="t" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(currentUser.displayName || '已登入')}</div><div class="s" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(currentUser.email || '')} · 閱讀紀錄與閃卡已即時同步</div></div>
          </div>
          <button class="btn" id="signout-btn">登出</button>
        </div>` : `
        <div class="setting-row">
          <div><div class="t">Google 帳號登入</div><div class="s">登入後可跨手機與電腦同步閱讀紀錄與閃卡複習進度</div></div>
          <button class="btn primary" id="signin-btn">登入 Google</button>
        </div>`}
      </div>
      <div class="section-head"><h2>外觀</h2></div>
      <div class="card">
        <div class="setting-row"><div><div class="t">主題</div><div class="s">跟隨系統或固定深淺色</div></div>
          <div class="segmented" id="theme-seg">${[['system', '系統'], ['light', '淺色'], ['dark', '深色']].map(([k, l]) => `<button data-v="${k}" class="${theme === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
        <div class="setting-row"><div><div class="t">字體大小</div><div class="s">閱讀筆記時的文字大小</div></div>
          <div class="segmented" id="font-seg">${[['md', '標準'], ['lg', '大']].map(([k, l]) => `<button data-v="${k}" class="${font === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      </div>

      <div class="section-head"><h2>同步</h2></div>
      <div class="card">
        <div class="setting-row"><div><div class="t">上次同步</div><div class="s">${new Date(idx.syncedAt).toLocaleString('zh-TW')}（${ago(idx.syncedAt)}）· 每 2 小時自動同步</div></div></div>
        <div class="setting-row"><div><div class="t">立即同步</div><div class="s">到 GitHub 按「Run workflow」，約 1–3 分鐘後重新整理即可看到更新</div></div>
          <a class="btn" href="${actionsUrl}" target="_blank" rel="noopener">${icon('refresh')}開啟</a></div>
        <div class="setting-row"><div><div class="t">重新載入</div><div class="s">取得伺服器上的最新版本</div></div>
          <button class="btn" id="reload">${icon('refresh')}重新載入</button></div>
      </div>

      <div class="section-head"><h2>複習進度</h2></div>
      <div class="card">
        <div class="setting-row"><div><div class="t">備份 / 還原</div><div class="s">進度存在這台裝置，換裝置時可匯出再匯入</div></div>
          <span style="display:flex;gap:8px"><button class="btn" id="exp">匯出</button><button class="btn" id="imp">匯入</button></span></div>
        <div class="setting-row"><div><div class="t">重設進度</div><div class="s">清除所有閃卡的複習紀錄</div></div>
          <button class="btn ghost" id="reset" style="color:var(--c-red)">重設</button></div>
      </div>
      <p class="muted" style="font-size:12.5px;text-align:center;margin-top:28px">在手機瀏覽器選「加入主畫面」，就能像 App 一樣開啟，離線也能看。</p>
    </div>`;
  const si = $('#signin-btn');
  if (si) si.onclick = async () => {
    try { await signInGoogle(); toast('已登入並開始同步'); }
    catch (e) { toast(e?.code === 'auth/popup-closed-by-user' ? '已取消登入' : `登入失敗：${e?.message || e}`); }
  };
  const so = $('#signout-btn');
  if (so) so.onclick = async () => { await signOutGoogle(); toast('已登出'); };
  $('#theme-seg').onclick = (e) => { const b = e.target.closest('button'); if (b) { setTheme(b.dataset.v); settingsView(); } };
  $('#font-seg').onclick = (e) => { const b = e.target.closest('button'); if (b) { prefs.set('font', b.dataset.v); applyFontSize(); settingsView(); } };
  $('#reload').onclick = () => location.reload();
  $('#exp').onclick = async () => {
    const data = exportSrs();
    try { await navigator.clipboard.writeText(data); toast('已複製到剪貼簿'); } catch { prompt('複製以下內容：', data); }
  };
  $('#imp').onclick = () => {
    const v = prompt('貼上之前匯出的內容：');
    if (!v) return;
    try { importSrs(v); toast('已匯入'); renderChrome('設定'); } catch { toast('格式錯誤'); }
  };
  $('#reset').onclick = () => { if (confirm('確定要清除所有複習紀錄？')) { resetSrs(); toast('已重設'); renderChrome('設定'); } };
}

// ---------- Sheet ----------
function openSheet(html) {
  closeSheet();
  $('#sheet-root').innerHTML = `<div class="sheet-backdrop"></div><div class="sheet" role="dialog"><div class="grip"></div>${html}</div>`;
  $('.sheet-backdrop').onclick = closeSheet;
  $('.sheet').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-jump]');
    if (a) { e.preventDefault(); jumpTo(a.dataset.jump); }
  });
}
function closeSheet() { $('#sheet-root').innerHTML = ''; }

function notFound() {
  view.innerHTML = '<div class="empty"><div class="big">🗒️</div>找不到這個頁面<br><br><a class="btn" href="#/">回首頁</a></div>';
  renderChrome();
}
function offline() {
  view.innerHTML = '<div class="empty"><div class="big">📡</div>目前離線，且這篇筆記還沒有快取<br><br><button class="btn" onclick="location.reload()">重試</button></div>';
}

// ---------- 章節出題測驗（單選 / 複選） ----------
async function quizView(scope, id) {
  let pages = [];
  let title = '測驗';
  let backHref = '#/';

  if (scope === 'c') {
    const c = idx.collById.get(id);
    if (!c) return notFound();
    pages = pagesIn(id);
    title = `${c.title} · 章節測驗`;
    backHref = `#/c/${id}`;
  } else if (scope === 'p') {
    const p = idx.pageById.get(id);
    if (!p) return notFound();
    pages = [p];
    title = `${p.title} · 測驗`;
    backHref = `#/p/${id}`;
  } else {
    return notFound();
  }

  setTitle(title);
  renderChrome(title, backHref);
  view.innerHTML = `<div class="quiz-wrap"><div class="crumbs"><a href="#/">首頁</a>${icon('chev')}<a href="${backHref}">返回</a></div><h1 class="h-display">${esc(title)}</h1><div id="quiz-host"><div class="card quiz-setup"><p class="muted" style="margin:0">正在載入章節內容以產生題目…</p></div></div></div>`;

  // 若為資料庫，預設抓最多 15 篇（可快速出題不卡頓）
  const sample = pages.length > 15 ? shuffle([...pages]).slice(0, 15) : pages;
  const loaded = [];
  for (const p of sample) {
    try {
      const content = await loadPage(p.id);
      loaded.push({ page: p, blocks: content.blocks });
    } catch { /* skip offline page */ }
  }
  const host = $('#quiz-host');
  if (!host) return;
  if (!loaded.length) {
    host.innerHTML = `<div class="empty"><div class="big">📡</div>無法載入章節內容<br><br><a class="btn" href="${backHref}">返回</a></div>`;
    return;
  }
  renderQuizWidget(host, loaded, { backHref });
}

function renderQuizWidget(container, sources, opts = {}) {
  let mode = 'mixed';
  let limit = 10;

  const showSetup = () => {
    const availAll = buildQuiz(sources, { mode: 'mixed', limit: Infinity });
    const availSingle = availAll.filter((q) => q.type === 'single').length;
    const availMulti = availAll.filter((q) => q.type === 'multi').length;
    if (!availAll.length) {
      container.innerHTML = `<div class="empty"><div class="big">📝</div>這篇內容目前較少，尚不足以自動產生選擇題。<br>請改用「重點」或「閃卡」複習。</div>`;
      return;
    }

    container.innerHTML = `
      <div class="card quiz-setup">
        <div>
          <b>章節自動出題測驗</b>
          <div class="muted" style="font-size:13.5px;margin-top:4px">
            可產生約 ${availAll.length} 題（單選 ${availSingle} 題 · 複選 ${availMulti} 題）
          </div>
        </div>
        <div class="row">
          <span class="lbl">題型</span>
          <div class="segmented" id="qz-mode">
            <button data-v="mixed" class="${mode === 'mixed' ? 'on' : ''}">混合</button>
            <button data-v="single" class="${mode === 'single' ? 'on' : ''}">單選</button>
            <button data-v="multi" class="${mode === 'multi' ? 'on' : ''}">複選</button>
          </div>
        </div>
        <div class="row">
          <span class="lbl">題數</span>
          <div class="segmented" id="qz-limit">
            ${[5, 10, 15].map((n) => `<button data-v="${n}" class="${limit === n ? 'on' : ''}">${n} 題</button>`).join('')}
            <button data-v="999" class="${limit === 999 ? 'on' : ''}">全部</button>
          </div>
        </div>
        <div class="quiz-actions">
          <button class="btn primary" id="qz-start">開始測驗</button>
        </div>
      </div>`;
    $('#qz-mode').onclick = (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      mode = b.dataset.v;
      $$('#qz-mode button').forEach((x) => x.classList.toggle('on', x.dataset.v === mode));
    };
    $('#qz-limit').onclick = (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      limit = +b.dataset.v;
      $$('#qz-limit button').forEach((x) => x.classList.toggle('on', +x.dataset.v === limit));
    };
    $('#qz-start').onclick = () => {
      const qs = buildQuiz(sources, { mode, limit: limit === 999 ? Infinity : limit });
      if (!qs.length) { toast('此題型目前沒有足夠題目，請改選「混合」'); return; }
      runQuiz(qs);
    };
  };

  const runQuiz = (qs) => {
    let i = 0;
    const records = []; // { q, chosen: number[], ok: boolean }

    const renderQ = () => {
      if (i >= qs.length) return showSummary();
      const q = qs[i];
      const chosen = new Set();
      let submitted = false;
      const isMulti = q.type === 'multi';

      const drawInner = () => {
        const correctSet = new Set(q.answer);
        const ok = submitted && correctSet.size === chosen.size && [...correctSet].every((x) => chosen.has(x));

        container.innerHTML = `
          <div class="review-top">
            <div class="progress"><i style="width:${(i / qs.length) * 100}%"></i></div>
            <span class="review-count">${i + 1} / ${qs.length}</span>
            <button class="icon-btn" id="qz-quit" aria-label="結束測驗">${icon('x')}</button>
          </div>
          <div class="card quiz-card">
            <div class="quiz-meta">
              <span class="quiz-type ${isMulti ? 'multi' : ''}">${isMulti ? '複選題' : esc(q.tag || '單選題')}</span>
              <span>${esc(q.pageTitle)}${q.ctx && q.ctx !== q.pageTitle ? ` › ${esc(q.ctx)}` : ''}</span>
            </div>
            <p class="quiz-q">${esc(q.question)}</p>
            <div class="quiz-opts">
              ${q.options.map((opt, idxOpt) => {
                const sel = chosen.has(idxOpt);
                const isRight = correctSet.has(idxOpt);
                let cls = isMulti ? 'multi' : '';
                if (!submitted && sel) cls += ' selected';
                if (submitted) {
                  if (isRight && sel) cls += ' correct';
                  else if (isRight && !sel) cls += ' missed';
                  else if (!isRight && sel) cls += ' wrong';
                }
                const mark = submitted
                  ? (isRight ? '✓' : sel ? '✕' : '')
                  : (sel ? '✓' : '');
                return `<button type="button" class="quiz-opt ${cls}" data-idx="${idxOpt}" ${submitted ? 'disabled' : ''}>
                  <span class="mark-box">${mark}</span>
                  <span>${esc(opt)}</span>
                </button>`;
              }).join('')}
            </div>
            ${submitted ? `
              <div class="quiz-explain ${ok ? 'ok' : 'bad'}">
                <b>${ok ? '✅ 答對了！' : '❌ 答錯了'}</b>\n${esc(q.explanation)}
                <div style="margin-top:8px"><a class="lnk" href="#/p/${q.pid}" data-qz-jump="${esc(q.jumpId)}">回筆記查看原文 →</a></div>
              </div>` : ''}
            <div class="quiz-actions">
              ${!submitted
                ? `<button class="btn primary" id="qz-submit" ${chosen.size ? '' : 'disabled'}>送出答案</button>`
                : `<button class="btn primary" id="qz-next">${i + 1 < qs.length ? '下一題' : '查看結果'}</button>`}
            </div>
          </div>`;

        $('#qz-quit').onclick = showSetup;
        $$('.quiz-opt', container).forEach((btn) => {
          btn.onclick = () => {
            if (submitted) return;
            const idxOpt = +btn.dataset.idx;
            if (isMulti) {
              if (chosen.has(idxOpt)) chosen.delete(idxOpt);
              else chosen.add(idxOpt);
              drawInner();
            } else {
              chosen.clear();
              chosen.add(idxOpt);
              submitted = true;
              const isOk = correctSet.size === chosen.size && [...correctSet].every((x) => chosen.has(x));
              records.push({ q, chosen: [...chosen], ok: isOk });
              drawInner();
            }
          };
        });
        const sub = $('#qz-submit');
        if (sub) sub.onclick = () => {
          if (!chosen.size) return;
          submitted = true;
          const isOk = correctSet.size === chosen.size && [...correctSet].every((x) => chosen.has(x));
          records.push({ q, chosen: [...chosen], ok: isOk });
          drawInner();
        };
        const nxt = $('#qz-next');
        if (nxt) nxt.onclick = () => { i++; renderQ(); };
        const jl = $('[data-qz-jump]', container);
        if (jl) jl.onclick = () => sessionStorage.setItem('jump', jl.dataset.qzJump);
      };
      drawInner();
    };

    const showSummary = () => {
      const right = records.filter((r) => r.ok).length;
      const pct = records.length ? Math.round((right / records.length) * 100) : 0;
      const wrongs = records.filter((r) => !r.ok);
      container.innerHTML = `
        <div class="card done-box" style="margin-bottom:16px">
          <div class="big">${pct >= 80 ? '🎉' : pct >= 60 ? '👍' : '📖'}</div>
          <h2 style="margin:8px 0 0">測驗完成！得分 ${pct} 分</h2>
          <div class="stat-row">
            <div><b>${right}</b>答對</div>
            <div><b>${wrongs.length}</b>答錯</div>
            <div><b>${records.length}</b>總題數</div>
          </div>
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
            ${wrongs.length ? `<button class="btn" id="qz-retry-wrong">只重測錯題（${wrongs.length}）</button>` : ''}
            <button class="btn primary" id="qz-again">重新出題</button>
            ${opts.backHref ? `<a class="btn" href="${opts.backHref}">返回</a>` : ''}
          </div>
        </div>
        ${wrongs.length ? `<h3 style="margin:18px 0 10px">錯題回顧</h3>` + wrongs.map((r) => `
          <div class="card quiz-review-item">
            <div class="qt">${esc(r.q.question)}</div>
            <div class="qa">${esc(r.q.explanation)}</div>
          </div>`).join('') : ''}`;
      $('#qz-again').onclick = showSetup;
      const rw = $('#qz-retry-wrong');
      if (rw) rw.onclick = () => runQuiz(wrongs.map((r) => r.q));
    };

    renderQ();
  };

  showSetup();
}

// ---------- 強制登入與授權驗證畫面 ----------
function renderAuthGate(state, email = '') {
  document.body.classList.add('auth-locked');
  if (state === 'loading') {
    view.innerHTML = `
      <div class="auth-card">
        <img class="auth-icon" src="${BASE}icon.svg" alt="GU" />
        <h1>筆記本</h1>
        <p>正在驗證登入狀態…</p>
      </div>`;
    return;
  }
  if (state === 'denied') {
    view.innerHTML = `
      <div class="auth-card">
        <img class="auth-icon" src="${BASE}icon.svg" alt="GU" />
        <h1>無存取權限</h1>
        <div class="auth-email">${esc(email)}</div>
        <p>此帳號不在授權名單中，無法檢視筆記內容。請改用已授權的 Google 帳號登入。</p>
        <button class="btn primary google" id="gate-switch">切換其他 Google 帳號</button>
        <div class="auth-note"><button class="btn ghost" id="gate-logout">登出</button></div>
      </div>`;
    $('#gate-switch').onclick = async () => {
      await signOutGoogle();
      try { await signInGoogle(); } catch (e) { toast(e?.code === 'auth/popup-closed-by-user' ? '已取消登入' : `登入失敗：${e?.message || e}`); }
    };
    $('#gate-logout').onclick = () => signOutGoogle();
    return;
  }
  // signed-out
  view.innerHTML = `
    <div class="auth-card">
      <img class="auth-icon" src="${BASE}icon.svg" alt="GU" />
      <h1>GU 筆記本</h1>
      <p>本網站僅供授權醫師查閱。<br>請使用已授權的 Google 帳號登入以繼續。</p>
      <button class="btn primary google" id="gate-login">使用 Google 帳號登入</button>
      <div class="auth-note">登入後會自動跨裝置同步閱讀進度與測驗紀錄</div>
    </div>`;
  $('#gate-login').onclick = async () => {
    try { await signInGoogle(); }
    catch (e) { toast(e?.code === 'auth/popup-closed-by-user' ? '已取消登入' : `登入失敗：${e?.message || e}`); }
  };
}

// ---------- Router ----------
async function router() {
  if (!authReady) return renderAuthGate('loading');
  if (!currentUser) return renderAuthGate('signin');
  if (!isAuthorizedUser(currentUser)) return renderAuthGate('denied', currentUser.email || '');
  if (!appLoaded) return;

  document.body.classList.remove('auth-locked');
  cleanup.forEach((f) => f());
  cleanup = [];
  chromeState = { title: null, back: null };
  closeSheet();
  const { parts, q } = route();
  const [a, b, c] = parts;
  window.scrollTo(0, 0);
  if (!a) homeView();
  else if (a === 'c') collectionView(b, q.get('cat'));
  else if (a === 'p') await pageView(b, c || 'read');
  else if (a === 'quiz') await quizView(b, c);
  else if (a === 'review' && !b) reviewHome();
  else if (a === 'review') reviewSession(b, c);
  else if (a === 'search') searchView(q.get('q') || '');
  else if (a === 'settings') settingsView();
  else notFound();
  view.focus({ preventScroll: true });
}

async function ensureAppLoaded() {
  if (appLoaded) return true;
  try {
    idx = await loadIndex();
  } catch (e) {
    document.body.classList.remove('auth-locked');
    view.innerHTML = `<div class="empty"><div class="big">📭</div><b>還沒有同步資料</b><br>請先執行 <code>npm run sync</code>，或等待 GitHub Actions 完成第一次同步。<br><small class="muted">${esc(e.message)}</small></div>`;
    renderChrome();
    return false;
  }
  setRenderContext({
    base: BASE,
    pageTitle: (id) => { const p = idx.pageById.get(id); return p && { title: p.title, emoji: p.icon?.emoji }; },
  });
  try { cards = await loadCards(); } catch { cards = []; }
  appLoaded = true;
  if (!listenersBound) {
    listenersBound = true;
    window.addEventListener('hashchange', router);
    addEventListener('scroll', () => $('#topbar').classList.toggle('scrolled', scrollY > 4), { passive: true });
    addEventListener('keydown', (e) => {
      if (e.key === '/' && !/input|textarea/i.test(document.activeElement.tagName) && isAuthorizedUser(currentUser)) {
        e.preventDefault();
        location.hash = '#/search';
      }
    });
  }
  return true;
}

async function start() {
  applyFontSize();
  renderAuthGate('loading');

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register(`${BASE}sw.js`).catch(() => {});
  }

  initAuth(async (user) => {
    authReady = true;
    currentUser = user;
    if (unsubSync) { unsubSync(); unsubSync = null; }

    if (!user) {
      setCloudHooks({ onSrsSave: null, onReadsSave: null });
      replaceReads({});
      renderAuthGate('signin');
      return;
    }

    if (!isAuthorizedUser(user)) {
      setCloudHooks({ onSrsSave: null, onReadsSave: null });
      replaceReads({});
      renderAuthGate('denied', user.email || '');
      return;
    }

    const ok = await ensureAppLoaded();
    if (!ok) return;

    setCloudHooks({
      onSrsSave: (d) => pushSrsCloud(user.uid, d),
      onReadsSave: (d) => pushReadsCloud(user.uid, d),
    });
    let firstSrs = true;
    let firstReads = true;
    unsubSync = subscribeUserSync(user.uid, {
      onSrs: (remote) => {
        const changed = remote ? mergeSrsCloud(remote) : false;
        if (firstSrs) {
          firstSrs = false;
          const local = getAllSrs();
          if (Object.keys(local).length) pushSrsCloud(user.uid, local);
        }
        if (changed) renderChrome();
      },
      onReads: (remote) => {
        const changed = remote ? mergeReadsCloud(remote) : false;
        if (firstReads) {
          firstReads = false;
          const local = getAllReads();
          if (Object.keys(local).length) pushReadsCloud(user.uid, local);
        }
        if (changed) router();
      },
    });
    router();
  });
}

start();
