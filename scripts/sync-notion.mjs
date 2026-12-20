#!/usr/bin/env node
// 從 Notion API 抓取筆記，輸出成 App 使用的 JSON 到 public/data/
//
// 環境變數：
//   NOTION_TOKEN       Notion Integration 的 Internal Integration Secret（必填）
//   NOTION_ROOT_IDS    要同步的根頁面 ID，逗號分隔（預設：「各種筆記」）
//   PREVIOUS_DATA_URL  上一次部署的資料網址（例如 https://xxx.github.io/Note-App/data）
//                      沒變動的頁面直接沿用，可大幅減少 API 呼叫
//   FULL_SYNC=1        忽略快取，全部重新抓取

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { flashcards, headings, highlights, pageText, plain } from '../src/lib/extract.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, '../public/data');
const TOKEN = process.env.NOTION_TOKEN;
const ROOT_IDS = (process.env.NOTION_ROOT_IDS || '41efd252c8ea80e189d0d7fb27806dc8')
  .split(',').map((s) => s.trim()).filter(Boolean);
const PREV = (process.env.PREVIOUS_DATA_URL || '').replace(/\/$/, '');
const FULL = process.env.FULL_SYNC === '1' || process.env.FULL_SYNC === 'true';

if (!TOKEN) {
  console.error('❌ 缺少 NOTION_TOKEN。請參考 README 建立 Notion Integration。');
  process.exit(1);
}

// ---------- Notion API（含限速與重試） ----------
const API = 'https://api.notion.com/v1';
const RATE = 3; // Notion 平均限制約每秒 3 次
let queue = Promise.resolve();
let lastCall = 0;
let calls = 0;

function throttle() {
  const p = queue.then(async () => {
    const wait = Math.max(0, lastCall + 1000 / RATE - Date.now());
    if (wait) await sleep(wait);
    lastCall = Date.now();
  });
  queue = p;
  return p;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function notion(method, url, body) {
  for (let attempt = 0; attempt < 6; attempt++) {
    await throttle();
    calls++;
    const res = await fetch(API + url, {
      method,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Notion-Version': '2022-06-28',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.ok) return res.json();
    if (res.status === 429 || res.status >= 500) {
      const ra = +res.headers.get('retry-after') || 2 ** attempt;
      console.warn(`  ⏳ ${res.status}，${ra}s 後重試 ${url}`);
      await sleep(ra * 1000);
      continue;
    }
    const text = await res.text();
    throw new Error(`Notion API ${res.status} ${url}: ${text}`);
  }
  throw new Error(`Notion API 重試失敗：${url}`);
}

async function paginate(method, url, body = {}) {
  const out = [];
  let cursor;
  do {
    const q = method === 'GET'
      ? `${url}${url.includes('?') ? '&' : '?'}page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`
      : url;
    const data = await notion(method, q, method === 'GET' ? undefined : { ...body, page_size: 100, start_cursor: cursor });
    out.push(...data.results);
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return out;
}

// ---------- 正規化 ----------
const normId = (id) => id.replace(/-/g, '');

function rich(rts = []) {
  return rts.map((r) => {
    const a = r.annotations || {};
    const o = { t: r.plain_text };
    if (a.bold) o.b = 1;
    if (a.italic) o.i = 1;
    if (a.underline) o.u = 1;
    if (a.strikethrough) o.s = 1;
    if (a.code) o.c = 1;
    if (a.color && a.color !== 'default') o.col = a.color;
    if (r.type === 'equation') o.eq = 1;
    if (r.type === 'mention' && r.mention?.type === 'page') o.page = normId(r.mention.page.id);
    else if (r.href) o.href = r.href;
    return o;
  });
}

function icon(i) {
  if (!i) return null;
  if (i.type === 'emoji') return { emoji: i.emoji };
  if (i.type === 'external') return { url: i.external.url };
  if (i.type === 'file') return null; // Notion 上傳的圖示網址一小時後失效
  return null;
}

const assets = []; // { url, file } 需要下載的 Notion 檔案

function fileUrl(f, id) {
  if (!f) return null;
  if (f.type === 'external') return f.external.url;
  if (f.type === 'file') {
    const ext = (new URL(f.file.url).pathname.match(/\.(png|jpe?g|gif|webp|svg|avif)$/i) || [, 'png'])[1];
    const name = `img/${normId(id)}.${ext.toLowerCase()}`;
    assets.push({ url: f.file.url, file: name });
    return `data/${name}`;
  }
  return null;
}

function prop(p) {
  switch (p.type) {
    case 'title': return { type: 'title', value: plain(rich(p.title)) };
    case 'rich_text': return { type: 'rich_text', value: plain(rich(p.rich_text)) };
    case 'select': return { type: 'select', value: p.select && { name: p.select.name, color: p.select.color } };
    case 'status': return { type: 'select', value: p.status && { name: p.status.name, color: p.status.color } };
    case 'multi_select': return { type: 'multi_select', value: p.multi_select.map((o) => ({ name: o.name, color: o.color })) };
    case 'number': return { type: 'number', value: p.number };
    case 'checkbox': return { type: 'checkbox', value: p.checkbox };
    case 'date': return { type: 'date', value: p.date && p.date.start };
    case 'url': return { type: 'url', value: p.url };
    case 'email': return { type: 'url', value: p.email && `mailto:${p.email}` };
    case 'created_time': return { type: 'date', value: p.created_time };
    case 'last_edited_time': return { type: 'date', value: p.last_edited_time };
    case 'formula': {
      const f = p.formula; return { type: 'rich_text', value: f[f.type] == null ? '' : String(f[f.type]) };
    }
    default: return null;
  }
}

function props(page) {
  const out = {};
  for (const [name, p] of Object.entries(page.properties || {})) {
    if (p.type === 'title') continue;
    const v = prop(p);
    if (v && v.value != null && v.value !== '' && !(Array.isArray(v.value) && !v.value.length)) out[name] = v;
  }
  return out;
}

const pageTitle = (page) => {
  const t = Object.values(page.properties || {}).find((p) => p.type === 'title');
  return t ? plain(rich(t.title)) || '未命名' : '未命名';
};

// 正規化 block；遇到子頁面 / 子資料庫時記錄下來
async function blocks(parentId, found) {
  const raw = await paginate('GET', `/blocks/${parentId}/children`);
  return Promise.all(raw.map((b) => block(b, found))).then((a) => a.filter(Boolean));
}

async function block(b, found) {
  const d = b[b.type] || {};
  const o = { id: normId(b.id), type: b.type };
  const kids = async (id = b.id) => (b.has_children ? blocks(id, found) : []);

  switch (b.type) {
    case 'paragraph':
    case 'bulleted_list_item':
    case 'numbered_list_item':
    case 'quote':
    case 'toggle':
      o.rt = rich(d.rich_text);
      if (d.color && d.color !== 'default') o.color = d.color;
      o.children = await kids();
      break;
    case 'heading_1':
    case 'heading_2':
    case 'heading_3':
      o.rt = rich(d.rich_text);
      if (d.is_toggleable) { o.toggleable = true; o.children = await kids(); }
      if (d.color && d.color !== 'default') o.color = d.color;
      break;
    case 'to_do':
      o.rt = rich(d.rich_text); o.checked = d.checked; o.children = await kids();
      break;
    case 'callout':
      o.rt = rich(d.rich_text); o.icon = icon(d.icon); o.color = d.color; o.children = await kids();
      break;
    case 'code':
      o.rt = rich(d.rich_text); o.lang = d.language;
      break;
    case 'equation':
      o.expr = d.expression;
      break;
    case 'divider':
      break;
    case 'image':
      o.url = fileUrl(d, b.id); o.caption = rich(d.caption);
      break;
    case 'video': case 'pdf': case 'file': case 'audio':
    case 'bookmark': case 'embed': case 'link_preview': {
      o.type = 'link';
      o.url = d.url || d.external?.url || d.file?.url;
      o.caption = rich(d.caption || []);
      if (!o.url) return null;
      break;
    }
    case 'table': {
      o.header = d.has_column_header; o.rowHeader = d.has_row_header;
      const rows = await paginate('GET', `/blocks/${b.id}/children`);
      o.rows = rows.map((r) => r.table_row.cells.map(rich));
      break;
    }
    case 'column_list': {
      const cols = await paginate('GET', `/blocks/${b.id}/children`);
      o.columns = await Promise.all(cols.map((c) => blocks(c.id, found)));
      break;
    }
    case 'synced_block':
      o.type = 'group';
      o.children = await kids(d.synced_from ? d.synced_from.block_id : b.id);
      break;
    case 'child_page':
      found.pages.push(normId(b.id));
      o.type = 'page_link'; o.page = normId(b.id); o.title = d.title;
      break;
    case 'link_to_page':
      if (d.type !== 'page_id') return null;
      o.type = 'page_link'; o.page = normId(d.page_id);
      break;
    case 'child_database':
      found.databases.push({ id: normId(b.id), title: d.title });
      o.type = 'db_link'; o.db = normId(b.id); o.title = d.title;
      break;
    default:
      return null; // table_of_contents、breadcrumb 等不需要
  }
  if (o.children && !o.children.length) delete o.children;
  return o;
}

// ---------- 上一次的資料（增量同步） ----------
async function loadPrev(rel) {
  try {
    if (PREV) {
      const r = await fetch(`${PREV}/${rel}`);
      if (!r.ok) return null;
      return rel.endsWith('.json') ? r.json() : Buffer.from(await r.arrayBuffer());
    }
    const buf = await fs.readFile(path.join(OUT, rel));
    return rel.endsWith('.json') ? JSON.parse(buf) : buf;
  } catch { return null; }
}

// ---------- 主流程 ----------
async function main() {
  const t0 = Date.now();
  const prevIndex = FULL ? null : await loadPrev('index.json');
  const prevEdited = new Map((prevIndex?.pages || []).map((p) => [p.id, p]));
  const prevPageFiles = new Map(); // 若 OUT 會被清空，先讀出沿用的頁面
  console.log(prevIndex ? `♻️  找到上次資料（${prevIndex.pages.length} 頁），只更新有變動的頁面` : '🆕 完整同步');

  const collections = [];
  const pageMeta = new Map(); // id -> meta（含 cid、props 等）
  const pageQueue = []; // [{ id, cid, parent }]

  const addPage = (raw, cid, parent = null) => {
    const id = normId(raw.id);
    if (pageMeta.has(id) || raw.archived || raw.in_trash) return;
    pageMeta.set(id, {
      id, cid, parent,
      title: pageTitle(raw),
      icon: icon(raw.icon),
      props: props(raw),
      lastEdited: raw.last_edited_time,
      created: raw.created_time,
      notion: raw.url,
    });
    pageQueue.push(id);
  };

  async function addDatabase(dbId, fallbackTitle, parentTitle) {
    const db = await notion('GET', `/databases/${dbId}`);
    const cid = normId(db.id);
    if (collections.some((c) => c.id === cid)) return;
    const schema = Object.entries(db.properties).map(([name, p]) => ({
      name, type: p.type,
      options: (p[p.type]?.options || []).map((o) => ({ name: o.name, color: o.color })),
    }));
    collections.push({
      id: cid,
      title: plain(rich(db.title)) || fallbackTitle || '資料庫',
      icon: icon(db.icon),
      description: plain(rich(db.description || [])),
      parent: parentTitle || null,
      schema: schema.filter((s) => !['title', 'created_by', 'last_edited_by', 'rollup', 'relation', 'people', 'files'].includes(s.type)),
    });
    const rows = await paginate('POST', `/databases/${dbId}/query`);
    rows.forEach((r) => addPage(r, cid));
    console.log(`📚 ${collections.at(-1).title}：${rows.length} 頁`);
  }

  // 1. 根頁面：底下的資料庫變成「分類」，子頁面歸在根頁面名下
  const roots = [];
  for (const rid of ROOT_IDS) {
    const root = await notion('GET', `/pages/${rid}`);
    const found = { pages: [], databases: [] };
    const rootBlocks = await blocks(rid, found);
    const title = pageTitle(root);
    roots.push({ id: normId(root.id), title, icon: icon(root.icon) });
    for (const db of found.databases) await addDatabase(db.id, db.title, title);
    if (found.pages.length) {
      const cid = normId(root.id);
      collections.push({ id: cid, title, icon: icon(root.icon), description: '', parent: null, schema: [] });
      for (const pid of found.pages) addPage(await notion('GET', `/pages/${pid}`), cid);
    }
    void rootBlocks;
  }

  // 2. 每個頁面：有變動才重新抓內容
  await fs.mkdir(path.join(OUT, 'pages'), { recursive: true });
  await fs.mkdir(path.join(OUT, 'img'), { recursive: true });
  const allCards = [];
  const search = [];
  let fetched = 0; let reused = 0;

  for (let qi = 0; qi < pageQueue.length; qi++) {
    const id = pageQueue[qi];
    const meta = pageMeta.get(id);
    const prev = prevEdited.get(id);
    let content = null;

    if (prev && prev.lastEdited === meta.lastEdited) {
      content = prevPageFiles.get(id) || (await loadPrev(`pages/${id}.json`));
      if (content) {
        // 沿用的頁面：一併沿用其圖片
        for (const f of content.assets || []) {
          try { await fs.access(path.join(OUT, f)); } catch {
            const buf = await loadPrev(f);
            if (buf) await fs.writeFile(path.join(OUT, f), buf);
          }
        }
        // 沿用頁面中的子頁面仍需加入佇列
        for (const sub of content.subpages || []) {
          if (!pageMeta.has(sub)) addPage(await notion('GET', `/pages/${sub}`), meta.cid, id);
        }
        reused++;
      }
    }

    if (!content) {
      const found = { pages: [], databases: [] };
      const before = assets.length;
      const bl = await blocks(id, found);
      const mine = assets.slice(before);
      content = { id, blocks: bl, assets: mine.map((a) => a.file), subpages: found.pages };
      for (const a of mine) {
        try {
          const r = await fetch(a.url);
          if (r.ok) await fs.writeFile(path.join(OUT, a.file), Buffer.from(await r.arrayBuffer()));
        } catch (e) { console.warn(`  ⚠️ 圖片下載失敗 ${a.file}: ${e.message}`); }
      }
      for (const sub of found.pages) {
        if (!pageMeta.has(sub)) addPage(await notion('GET', `/pages/${sub}`), meta.cid, id);
      }
      for (const db of found.databases) await addDatabase(db.id, db.title, meta.title);
      fetched++;
      console.log(`  ✏️  ${meta.title}`);
    }

    await fs.writeFile(path.join(OUT, 'pages', `${id}.json`), JSON.stringify(content));
    const cards = flashcards(meta, content.blocks);
    allCards.push(...cards);
    meta.toc = headings(content.blocks).filter((h) => h.level <= 2).map((h) => h.text);
    meta.stats = {
      cards: cards.length,
      highlights: highlights(content.blocks).reduce((n, s) => n + s.items.length, 0),
    };
    search.push({ id, text: [meta.title, ...Object.values(meta.props).map(propText), pageText(content.blocks)].join('\n') });
  }

  // 3. 輸出
  const index = {
    syncedAt: new Date().toISOString(),
    roots,
    collections,
    pages: [...pageMeta.values()],
  };
  await fs.writeFile(path.join(OUT, 'index.json'), JSON.stringify(index));
  await fs.writeFile(path.join(OUT, 'cards.json'), JSON.stringify(allCards));
  await fs.writeFile(path.join(OUT, 'search.json'), JSON.stringify(search));

  // 清掉已不存在的頁面檔
  const keep = new Set([...pageMeta.keys()].map((id) => `${id}.json`));
  for (const f of await fs.readdir(path.join(OUT, 'pages'))) {
    if (!keep.has(f)) await fs.unlink(path.join(OUT, 'pages', f));
  }

  console.log(`\n✅ 完成：${pageMeta.size} 頁（更新 ${fetched}、沿用 ${reused}），${allCards.length} 張閃卡，API 呼叫 ${calls} 次，耗時 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

function propText(p) {
  if (Array.isArray(p.value)) return p.value.map((v) => v.name).join(' ');
  if (p.value && typeof p.value === 'object') return p.value.name;
  return String(p.value ?? '');
}

main().catch((e) => {
  console.error('❌ 同步失敗：', e.message);
  if (/401|unauthorized/i.test(e.message)) console.error('   → NOTION_TOKEN 錯誤或已失效');
  if (/404|object_not_found/i.test(e.message)) console.error('   → 頁面沒有分享給 Integration（在 Notion 頁面右上角 ⋯ → Connections 加入）');
  process.exit(1);
});
