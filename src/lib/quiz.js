// 自動從筆記內容產生「單選題」與「複選題」測驗（無需外部 API，離線可用）
import { isHeading, plain, splitLabel, walk } from './extract.js';

const cleanText = (s = '') => String(s).replace(/\s+/g, ' ').replace(/[•·]\s*/g, '').trim();
const shortText = (s = '', max = 96) => {
  const t = cleanText(s);
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
};

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function uniqueStrings(arr) {
  const seen = new Set();
  return arr.filter((s) => {
    const k = cleanText(s).toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function pickDistractors(pool, excludeList, count = 3) {
  const excl = new Set(excludeList.map((x) => cleanText(x).toLowerCase()));
  const cands = uniqueStrings(pool).filter((x) => !excl.has(cleanText(x).toLowerCase()));
  return shuffle(cands).slice(0, count);
}

/**
 * 從單一頁面的 blocks 擷取可用於出題的素材
 */
function extractItems(page, blocks = []) {
  const labelled = [];   // { id, sec, label, desc }
  const multiGroups = []; // { id, sec, title, points: string[] }
  const pitfalls = [];   // { id, title, myth, risk, fix }
  const tableRows = [];  // { id, sec, head, key, vals: string[] }

  let sec = page.title;
  let inPitfalls = false;
  let pitfallLevel = 9;

  walk(blocks, (b) => {
    if (isHeading(b)) {
      const lvl = +b.type.slice(-1);
      const t = cleanText(plain(b.rt));
      sec = t || sec;
      if (/高危決策陷阱|pitfalls/i.test(t)) {
        inPitfalls = true;
        pitfallLevel = lvl;
      } else if (lvl <= pitfallLevel) {
        inPitfalls = false;
        pitfallLevel = 9;
      }
      return;
    }

    // 1. 高危決策陷阱（Pitfalls）
    if (inPitfalls && (b.type === 'numbered_list_item' || b.type === 'bulleted_list_item') && b.children?.length) {
      const title = cleanText(plain(b.rt));
      let myth = ''; let risk = ''; let fix = '';
      for (const ch of b.children) {
        const s = splitLabel(ch.rt);
        if (!s) continue;
        const body = cleanText(plain(s.rest));
        if (/誤區|陷阱/.test(s.label)) myth = body;
        else if (/機轉|風險/.test(s.label)) risk = body;
        else if (/正解|處置|原則|建議/.test(s.label)) fix = body;
      }
      if (title && fix) {
        pitfalls.push({ id: b.id, sec, title: shortText(title, 90), myth, risk, fix: shortText(fix, 100) });
      }
      return;
    }

    // 2. 標籤條目（單選題素材）
    if (/list_item|paragraph/.test(b.type) && Array.isArray(b.rt)) {
      const s = splitLabel(b.rt);
      if (!s) return;
      const label = cleanText(s.label);
      const desc = cleanText(plain(s.rest));
      if (label.length >= 2 && label.length <= 42 && !/^(誤區|陷阱|機轉|風險|正解)/.test(label)) {
        if (desc.length >= 6 && desc.length <= 160) {
          labelled.push({ id: b.id, sec, label, desc: shortText(desc, 100) });
        }
        // 若底下有 2–5 個子條目，也可以出成「複選題」
        const kids = (b.children || [])
          .map((k) => {
            const ks = Array.isArray(k.rt) ? splitLabel(k.rt) : null;
            const text = ks ? `${cleanText(ks.label)}：${cleanText(plain(ks.rest))}` : cleanText(plain(k.rt || []));
            return shortText(text, 85);
          })
          .filter((t) => t.length >= 6 && t.length <= 90);
        if (kids.length >= 2 && !/誤區|陷阱/.test(label)) {
          multiGroups.push({ id: b.id, sec, title: label, points: kids.slice(0, 3) });
        }
      }
    }

    // 3. 表格（單選題素材）
    if (b.type === 'table' && b.header && b.rows?.length > 2 && b.rows[0].length >= 2) {
      const head = b.rows[0].map((c) => cleanText(plain(c)));
      for (let i = 1; i < b.rows.length; i++) {
        const row = b.rows[i];
        const key = shortText(plain(row[0]), 50);
        const vals = row.slice(1).map((c) => shortText(plain(c), 95));
        if (key && vals.some((v) => v.length >= 4)) {
          tableRows.push({ id: b.id, sec, head, key, vals });
        }
      }
    }
  });

  return { labelled, multiGroups, pitfalls, tableRows };
}

/**
 * 從一或多篇頁面產生單選＋複選測驗題
 * @param {Array<{page:object, blocks:Array}>} sources
 * @param {{ mode?:'mixed'|'single'|'multi', limit?:number }} opts
 */
export function buildQuiz(sources = [], opts = {}) {
  const mode = opts.mode || 'mixed';
  const limit = opts.limit || 10;

  const allLabelled = [];
  const allMulti = [];
  const allPitfalls = [];
  const allTables = [];

  for (const { page, blocks } of sources) {
    const it = extractItems(page, blocks);
    it.labelled.forEach((x) => allLabelled.push({ ...x, pid: page.id, pageTitle: page.title }));
    it.multiGroups.forEach((x) => allMulti.push({ ...x, pid: page.id, pageTitle: page.title }));
    it.pitfalls.forEach((x) => allPitfalls.push({ ...x, pid: page.id, pageTitle: page.title }));
    it.tableRows.forEach((x) => allTables.push({ ...x, pid: page.id, pageTitle: page.title }));
  }

  const labelPool = allLabelled.map((x) => x.label);
  const descPool = allLabelled.map((x) => x.desc);
  const fixPool = [...allPitfalls.map((x) => x.fix), ...allLabelled.map((x) => x.desc)];
  const multiPointPool = [
    ...allMulti.flatMap((g) => g.points),
    ...allLabelled.map((x) => `${x.label}：${x.desc}`),
  ];

  const questions = [];

  // --- 單選題：高危決策陷阱（優先） ---
  if (mode !== 'multi') {
    for (const pf of shuffle(allPitfalls)) {
      const dist = pickDistractors(fixPool, [pf.fix], 3);
      if (dist.length < 3) continue;
      const options = shuffle([pf.fix, ...dist]);
      questions.push({
        id: `pf:${pf.id}`,
        type: 'single',
        tag: '高危陷阱',
        pid: pf.pid,
        pageTitle: pf.pageTitle,
        jumpId: pf.id,
        ctx: pf.sec,
        question: `針對陷阱「${pf.title}」，下列何者為正確處置／原則？`,
        options,
        answer: [options.indexOf(pf.fix)],
        explanation: `${pf.myth ? `誤區：${pf.myth}\n` : ''}${pf.risk ? `風險：${pf.risk}\n` : ''}正解：${pf.fix}`,
      });
    }

    // --- 單選題：標籤 ⇄ 描述 ---
    for (const item of shuffle(allLabelled)) {
      const askLabel = Math.random() < 0.45 && labelPool.length >= 4;
      if (askLabel) {
        const dist = pickDistractors(labelPool, [item.label], 3);
        if (dist.length < 3) continue;
        const options = shuffle([item.label, ...dist]);
        questions.push({
          id: `lb1:${item.id}`,
          type: 'single',
          tag: '單選',
          pid: item.pid,
          pageTitle: item.pageTitle,
          jumpId: item.id,
          ctx: item.sec,
          question: `在「${item.sec}」中，下列描述對應何者？\n「${item.desc}」`,
          options,
          answer: [options.indexOf(item.label)],
          explanation: `${item.label}：${item.desc}`,
        });
      } else {
        const dist = pickDistractors(descPool, [item.desc], 3);
        if (dist.length < 3) continue;
        const options = shuffle([item.desc, ...dist]);
        questions.push({
          id: `lb2:${item.id}`,
          type: 'single',
          tag: '單選',
          pid: item.pid,
          pageTitle: item.pageTitle,
          jumpId: item.id,
          ctx: item.sec,
          question: `關於「${item.label}」，下列敘述何者正確？`,
          options,
          answer: [options.indexOf(item.desc)],
          explanation: `${item.label}：${item.desc}`,
        });
      }
    }

    // --- 單選題：表格 ---
    const tableKeyPool = allTables.map((r) => r.key);
    for (const row of shuffle(allTables)) {
      const colIdx = row.vals.findIndex((v) => v.length >= 4);
      if (colIdx < 0) continue;
      const dist = pickDistractors(tableKeyPool, [row.key], 3);
      if (dist.length < 3) continue;
      const options = shuffle([row.key, ...dist]);
      const colName = row.head[colIdx + 1] || '說明';
      questions.push({
        id: `tb:${row.id}:${row.key}`,
        type: 'single',
        tag: '表格單選',
        pid: row.pid,
        pageTitle: row.pageTitle,
        jumpId: row.id,
        ctx: row.sec,
        question: `依「${row.sec}」表格，若「${colName}」為：\n「${row.vals[colIdx]}」\n則對應的「${row.head[0] || '項目'}」為何？`,
        options,
        answer: [options.indexOf(row.key)],
        explanation: `${row.key} — ${colName}：${row.vals[colIdx]}`,
      });
    }
  }

  // --- 複選題：多子項條目 ---
  if (mode !== 'single') {
    for (const g of shuffle(allMulti)) {
      const correctCount = Math.min(g.points.length, Math.random() < 0.5 ? 2 : 3);
      const corrects = shuffle(g.points).slice(0, correctCount);
      const distCount = corrects.length === 3 ? 2 : 2;
      const dist = pickDistractors(multiPointPool, [...g.points, ...corrects], distCount);
      if (dist.length < 2) continue;
      const options = shuffle([...corrects, ...dist]);
      const answer = corrects.map((c) => options.indexOf(c)).sort((a, b) => a - b);
      questions.push({
        id: `mc:${g.id}`,
        type: 'multi',
        tag: '複選',
        pid: g.pid,
        pageTitle: g.pageTitle,
        jumpId: g.id,
        ctx: g.sec,
        question: `關於「${g.title}」，下列敘述哪些正確？（複選）`,
        options,
        answer,
        explanation: `正確項目：\n${corrects.map((c) => `• ${c}`).join('\n')}`,
      });
    }
  }

  const dedup = [];
  const seenQ = new Set();
  for (const q of shuffle(questions)) {
    if (seenQ.has(q.question)) continue;
    seenQ.add(q.question);
    dedup.push(q);
  }

  return dedup.slice(0, limit === Infinity ? dedup.length : limit);
}
