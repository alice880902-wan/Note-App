// 把正規化後的 Notion blocks 轉成 HTML
import { splitLabel } from './lib/extract.js';

export const esc = (s = '') =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function safeUrl(u = '') {
  const s = String(u || '').trim();
  if (!s) return '';
  if (/^(https?:|mailto:|#|\.\/|\/)/i.test(s)) return s;
  return '';
}

let ctx = { pageTitle: () => null, base: './', resolveImage: () => null };
export function setRenderContext(c) { ctx = { ...ctx, ...c }; }

/** rich text → HTML */
export function rt(list = []) {
  return list.map(span).join('');
}

function span(r) {
  let h = esc(r.t).replace(/\n/g, '<br>');
  if (!h) return '';
  if (r.c) h = `<code>${h}</code>`;
  if (r.eq) h = `<span class="eq">${h}</span>`;
  if (r.s) h = `<s>${h}</s>`;
  if (r.u) h = `<u>${h}</u>`;
  if (r.i) h = `<em>${h}</em>`;
  if (r.b) h = `<strong>${h}</strong>`;
  if (r.col) {
    if (r.col.endsWith('_background')) h = `<span class="b-${r.col.replace('_background', '')}">${h}</span>`;
    else h = `<span class="c-${r.col}${r.b ? ' mark' : ''}">${h}</span>`;
  }
  if (r.page) h = `<a class="lnk" href="#/p/${esc(r.page)}">${h}</a>`;
  else if (r.href) {
    const internal = r.href.match(/^\/([0-9a-f]{32})/);
    const clean = safeUrl(r.href);
    if (internal) h = `<a class="lnk" href="#/p/${internal[1]}">${h}</a>`;
    else if (clean) h = `<a class="lnk" href="${esc(clean)}" target="_blank" rel="noopener noreferrer">${h}</a>`;
  }
  return h;
}

/** 渲染一般 list item / paragraph 內文：偵測「**標籤：** 內容」 */
function labelled(list) {
  const s = splitLabel(list);
  if (!s) return rt(list);
  return `<span class="term">${esc(s.label)}：</span>${rt(s.rest)}`;
}

const PITFALL_HEADING = /高危決策陷阱|pitfalls/i;

/** blocks → HTML（連續的清單項目會合併成 ul/ol） */
export function blocks(list = [], opts = {}) {
  let html = '';
  let inPitfalls = !!opts.inPitfalls;
  let pitfallLevel = opts.pitfallLevel ?? 9;

  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (/^heading_[123]$/.test(b.type)) {
      const lvl = +b.type.slice(-1);
      const txt = (b.rt || []).map((r) => r.t).join('');
      if (PITFALL_HEADING.test(txt)) {
        inPitfalls = true;
        pitfallLevel = lvl;
      } else if (lvl <= pitfallLevel) {
        inPitfalls = false;
        pitfallLevel = 9;
      }
    }

    if (inPitfalls && (b.type === 'bulleted_list_item' || b.type === 'numbered_list_item')) {
      let items = '';
      while (i < list.length && (list[i].type === 'bulleted_list_item' || list[i].type === 'numbered_list_item')) {
        items += listItem(list[i++], true);
      }
      i--;
      html += `<ul class="pitfalls-list">${items}</ul>`;
    } else if (inPitfalls && b.type === 'paragraph' && (b.rt?.some((r) => r.t.trim()) || b.children?.length)) {
      let items = '';
      while (i < list.length && list[i].type === 'paragraph' && (list[i].rt?.some((r) => r.t.trim()) || list[i].children?.length)) {
        items += listItem(list[i++], true);
      }
      i--;
      html += `<ul class="pitfalls-list">${items}</ul>`;
    } else if (b.type === 'bulleted_list_item' || b.type === 'numbered_list_item') {
      const tag = b.type === 'bulleted_list_item' ? 'ul' : 'ol';
      let items = '';
      while (i < list.length && list[i].type === b.type) items += listItem(list[i++], false);
      i--;
      html += `<${tag}>${items}</${tag}>`;
    } else if (b.type === 'to_do') {
      let items = '';
      while (i < list.length && list[i].type === 'to_do') {
        const t = list[i++];
        items += `<li class="todo${t.checked ? ' done' : ''}" id="b-${t.id}"><input type="checkbox" disabled ${t.checked ? 'checked' : ''}><span>${rt(t.rt)}</span></li>${t.children ? `<li style="list-style:none">${blocks(t.children)}</li>` : ''}`;
      }
      i--;
      html += `<ul>${items}</ul>`;
    } else {
      html += block(b, { inPitfalls, pitfallLevel });
    }
  }
  return html;
}

function listItem(b, inPitfalls = false) {
  const s = splitLabel(b.rt);
  const kids = b.children ? blocks(b.children, inPitfalls ? { inPitfalls: true, pitfallLevel: 9 } : {}) : '';
  // 只有標籤、底下有子項 → 呈現為分組小標題（Pitfalls 區維持列點）
  if (!inPitfalls && s && !s.rest.some((r) => r.t.trim()) && b.children?.length) {
    return `<li class="group" id="b-${b.id}"><div class="group-label">${esc(s.label)}</div>${kids}</li>`;
  }
  return `<li id="b-${b.id}">${labelled(b.rt)}${kids}</li>`;
}

function block(b) {
  const id = `id="b-${b.id}"`;
  const kids = () => (b.children ? blocks(b.children) : '');
  switch (b.type) {
    case 'paragraph':
      if (!b.rt?.length && !b.children) return '';
      return `<p ${id}${b.color ? ` class="${colorClass(b.color)}"` : ''}>${labelled(b.rt)}</p>${kids() ? `<div style="padding-left:1.5em">${kids()}</div>` : ''}`;
    case 'heading_1':
    case 'heading_2':
    case 'heading_3': {
      const tag = { heading_1: 'h2', heading_2: 'h3', heading_3: 'h4' }[b.type];
      const h = `<${tag} ${id}>${rt(b.rt)}</${tag}>`;
      if (b.toggleable) return `<details class="toggle" open><summary>${h}</summary><div class="tg-body">${kids()}</div></details>`;
      return h;
    }
    case 'toggle':
      return `<details class="toggle" ${id}><summary><span>${labelled(b.rt)}</span></summary><div class="tg-body">${kids()}</div></details>`;
    case 'quote':
      return `<blockquote ${id}>${rt(b.rt)}${kids()}</blockquote>`;
    case 'callout': {
      const ic = b.icon?.emoji ? esc(b.icon.emoji) : b.icon?.url ? `<img src="${esc(b.icon.url)}" width="20" height="20" alt="">` : '💡';
      return `<div class="callout ${esc(b.color || '')}" ${id}><div class="ci">${ic}</div><div class="cb"><p>${rt(b.rt)}</p>${kids()}</div></div>`;
    }
    case 'code':
      return `<pre ${id}><code>${esc(b.rt.map((r) => r.t).join(''))}</code></pre>`;
    case 'equation':
      return `<pre ${id} class="eq"><code>${esc(b.expr)}</code></pre>`;
    case 'divider':
      return '<hr>';
    case 'image': {
      const alt = b.caption?.map((r) => r.t).join('') || '';
      if (b.url?.startsWith('data/')) {
        const resolved = ctx.resolveImage?.(b.url);
        const imgTag = resolved
          ? `<img src="${esc(resolved)}" data-enc-src="${esc(b.url)}" loading="lazy" alt="${esc(alt)}">`
          : `<img data-enc-src="${esc(b.url)}" class="enc-img loading" alt="${esc(alt)}">`;
        return `<figure ${id}>${imgTag}${b.caption?.length ? `<figcaption>${rt(b.caption)}</figcaption>` : ''}</figure>`;
      }
      const clean = safeUrl(b.url);
      if (!clean) return '';
      return `<figure ${id}><img src="${esc(clean)}" loading="lazy" alt="${esc(alt)}">${b.caption?.length ? `<figcaption>${rt(b.caption)}</figcaption>` : ''}</figure>`;
    }
    case 'link':
      return `<a class="bookmark" href="${esc(b.url)}" target="_blank" rel="noopener">${icon('link')}<span>${b.caption?.length ? rt(b.caption) : esc(b.url)}</span></a>`;
    case 'table':
      return table(b);
    case 'column_list':
      return `<div class="columns" style="--n:${b.columns.length}">${b.columns.map((c) => `<div>${blocks(c)}</div>`).join('')}</div>`;
    case 'group':
      return kids();
    case 'page_link': {
      const p = ctx.pageTitle(b.page);
      return `<a class="page-link" href="#/p/${b.page}">${p?.emoji || '📄'} ${esc(p?.title || b.title || '頁面')}</a>`;
    }
    case 'db_link':
      return `<a class="page-link" href="#/c/${b.db}">🗂️ ${esc(b.title || '資料庫')}</a>`;
    default:
      return '';
  }
}

function table(b) {
  const rows = b.rows || [];
  if (!rows.length) return '';
  const cell = (c, tag) => `<${tag}>${rt(c)}</${tag}>`;
  let head = '';
  let body = rows;
  if (b.header) {
    head = `<thead><tr>${rows[0].map((c) => cell(c, 'th')).join('')}</tr></thead>`;
    body = rows.slice(1);
  }
  const tb = body.map((r) => `<tr>${r.map((c, j) => cell(c, b.rowHeader && j === 0 ? 'th' : 'td')).join('')}</tr>`).join('');
  return `<div class="table-wrap" id="b-${b.id}"><table>${head}<tbody>${tb}</tbody></table></div>`;
}

const colorClass = (c) => (c.endsWith('_background') ? `b-${c.replace('_background', '')}` : `c-${c}`);

// ---------- 圖示 ----------
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h5v-6h4v6h5V9.5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  cards: '<rect x="3" y="6" width="14" height="14" rx="2.5"/><path d="M7 3h11.5A2.5 2.5 0 0 1 21 5.5V17"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  chev: '<path d="m9 18 6-6-6-6"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  ext: '<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  bookmark: '<path d="M6 4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18l-7-4-7 4V4z"/>',
  bookmarkFill: '<path fill="currentColor" d="M6 4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18l-7-4-7 4V4z"/>',
  quiz: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16"/>',
  note: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
};
export const icon = (n, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] || ''}</svg>`;
