// 共用的「重點擷取」邏輯：同步腳本（Node）與前端（瀏覽器）都會用到。
// 不可使用任何 DOM / Node 專屬 API。

/** 把 rich text 陣列轉成純文字 */
export function plain(rt = []) {
  return rt.map((r) => r.t).join('');
}

const LABEL_END = /[：:]\s*$/;

/**
 * 若一段 rich text 以粗體「標籤：」開頭，拆成 { label, rest }。
 * 例如 **風險分層：** 細分為五級 → label = "風險分層", rest = [細分為五級]
 */
export function splitLabel(rt = []) {
  if (!rt.length) return null;
  let i = 0;
  let label = '';
  while (i < rt.length && rt[i].b) {
    label += rt[i].t;
    i++;
    if (LABEL_END.test(label)) break;
  }
  if (!label || !LABEL_END.test(label)) return null;
  const rest = rt.slice(i);
  // 去掉 rest 開頭的空白
  if (rest.length && /^\s+/.test(rest[0].t)) {
    rest[0] = { ...rest[0], t: rest[0].t.replace(/^\s+/, '') };
    if (!rest[0].t) rest.shift();
  }
  return { label: label.replace(LABEL_END, '').trim(), rest };
}

export const isColored = (r) => r.col && r.col !== 'default' && !r.col.endsWith('_background');
export const isHeading = (b) => /^heading_[123]$/.test(b.type);
const hasRt = (b) => Array.isArray(b.rt);

/** 依序走訪所有 block（深度優先），callback(block, ancestors) */
export function walk(blocks = [], cb, ancestors = []) {
  for (const b of blocks) {
    cb(b, ancestors);
    if (b.children?.length) walk(b.children, cb, [...ancestors, b]);
    if (b.columns) b.columns.forEach((col) => walk(col, cb, [...ancestors, b]));
  }
}

/** 取得頁面目錄（標題列表） */
export function headings(blocks = []) {
  const out = [];
  walk(blocks, (b) => {
    if (isHeading(b)) out.push({ id: b.id, level: +b.type.slice(-1), text: plain(b.rt) });
  });
  return out;
}

/**
 * 依章節整理「重點」：每個標題底下，收集含有顏色標記的條目。
 * 回傳 [{ heading, items: [{ id, label, spans:[{t,col}] }], callouts: [rt] }]
 */
export function highlights(blocks = []) {
  const sections = [];
  let cur = { heading: null, id: null, items: [], callouts: [] };
  sections.push(cur);
  walk(blocks, (b, anc) => {
    if (isHeading(b)) {
      cur = { heading: plain(b.rt), id: b.id, level: +b.type.slice(-1), items: [], callouts: [] };
      sections.push(cur);
      return;
    }
    if (b.type === 'callout' || b.type === 'quote') {
      if (b.rt?.length) cur.callouts.push({ id: b.id, rt: b.rt, icon: b.icon, type: b.type });
      return;
    }
    if (b.type === 'table' && b.rows?.length) {
      const start = b.header ? 1 : 0;
      for (let ri = start; ri < b.rows.length; ri++) {
        const row = b.rows[ri];
        const rowSpans = [];
        row.forEach((cell) => {
          const sp = coloredSpans(cell);
          if (sp.length) rowSpans.push(...sp);
        });
        if (!rowSpans.length) continue;
        const lbl = plain(row[0]).replace(/\s+/g, ' ').trim();
        cur.items.push({ id: `${b.id}`, label: lbl || null, parent: '表格', spans: rowSpans });
      }
      return;
    }
    if (!hasRt(b) || anc.some((a) => a.type === 'callout')) return;
    const spans = coloredSpans(b.rt);
    if (!spans.length) return;
    const sl = splitLabel(b.rt);
    // 找最近的有標籤祖先，當作上下文
    let parentLabel = null;
    for (let k = anc.length - 1; k >= 0; k--) {
      const s = hasRt(anc[k]) && splitLabel(anc[k].rt);
      if (s) { parentLabel = s.label; break; }
    }
    cur.items.push({ id: b.id, label: sl?.label || null, parent: parentLabel, spans });
  });
  return sections.filter((s) => s.items.length || s.callouts.length);
}

/** 取出有顏色的片段，並合併相鄰、同顏色者 */
function coloredSpans(rt) {
  const out = [];
  let prevColored = null;
  for (const r of rt) {
    if (!isColored(r)) { prevColored = null; continue; }
    if (prevColored && prevColored.col === r.col) prevColored.t += r.t;
    else { prevColored = { t: r.t, col: r.col }; out.push(prevColored); }
  }
  return out.filter((s) => s.t.trim());
}

const CARD_PROP = /結論|重點|摘要|summary|takeaway|key/i;

/**
 * 從一個頁面產生閃卡
 *   1. Toggle（含可折疊標題）：正面 = 標題，背面 = 內容
 *   2. 「**標籤：** 內容」條目：正面 = 標籤（附章節脈絡），背面 = 內容與子項
 *   3. 有表頭的表格：每列一張卡，正面 = 第一欄，背面 = 其他欄
 *   4. 頁面屬性中的「結論 / 重點」文字：正面 = 頁面標題，背面 = 該屬性
 */
export function flashcards(page, blocks = []) {
  const cards = [];
  const sectionOf = new Map();
  let section = null;
  walk(blocks, (b) => {
    if (isHeading(b)) section = plain(b.rt);
    sectionOf.set(b.id, section);
  });

  // 4. 屬性卡
  for (const [name, p] of Object.entries(page.props || {})) {
    if (p.type === 'rich_text' && p.value && CARD_PROP.test(name)) {
      cards.push({
        id: `${page.id}:${name}`,
        ctx: [name],
        front: [{ t: page.title, b: true }],
        back: [{ type: 'paragraph', rt: [{ t: p.value }] }],
      });
    }
  }

  walk(blocks, (b, anc) => {
    const ctx = [];
    const sec = sectionOf.get(b.id);
    if (sec) ctx.push(sec);
    for (const a of anc) {
      const s = hasRt(a) && splitLabel(a.rt);
      if (s) ctx.push(s.label);
    }

    // 1. toggle
    if ((b.type === 'toggle' || (isHeading(b) && b.toggleable)) && b.children?.length) {
      cards.push({ id: b.id, ctx, front: b.rt, back: b.children });
      return;
    }

    // 2. 標籤條目
    if (/list_item|paragraph/.test(b.type) && hasRt(b)) {
      const s = splitLabel(b.rt);
      if (!s) return;
      const hasRest = plain(s.rest).trim().length > 0;
      const kids = b.children || [];
      const kidsAreLabels = kids.some((k) => hasRt(k) && splitLabel(k.rt));
      if (!hasRest && (!kids.length || kidsAreLabels)) return; // 純容器，交給子項
      const back = [];
      if (hasRest) back.push({ type: 'paragraph', rt: s.rest });
      if (kids.length) back.push(...kids);
      cards.push({ id: b.id, ctx, front: [{ t: s.label, b: true }], back });
      return;
    }

    // 3. 表格
    if (b.type === 'table' && b.header && b.rows?.length > 1 && b.rows[0].length >= 2) {
      const head = b.rows[0];
      b.rows.slice(1).forEach((row, i) => {
        if (!plain(row[0]).trim()) return;
        cards.push({
          id: `${b.id}:${i}`,
          ctx: [...ctx, plain(head[0])],
          front: row[0],
          back: row.slice(1).map((cell, j) => ({
            type: 'paragraph',
            rt: [{ t: `${plain(head[j + 1])}：`, b: true }, ...splitBreaks(cell)],
          })),
        });
      });
    }
  });
  return cards.map((c) => ({ ...c, pid: page.id }));
}

function splitBreaks(rt) {
  return rt.length ? [{ t: '\n' }, ...rt] : rt;
}

/** 頁面的純文字（給全文搜尋用） */
export function pageText(blocks = []) {
  const parts = [];
  walk(blocks, (b) => {
    if (hasRt(b)) parts.push(plain(b.rt));
    if (b.rows) b.rows.forEach((r) => parts.push(r.map(plain).join(' ')));
    if (b.caption) parts.push(plain(b.caption));
  });
  return parts.join('\n');
}
