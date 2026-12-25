#!/usr/bin/env node
// 使用 Gemini API 預先產生各章節「臨床情境題」題庫，以 AES-256-GCM 加密存成 public/data/quiz-bank.enc
//
// 環境變數：
//   GEMINI_API_KEY              Gemini API Key（必填；未設定時略過不產檔）
//   DATA_ENCRYPTION_KEY         32-byte AES-256 金鑰的 base64 字串（有設 GEMINI_API_KEY 時必填）
//   DATA_ENCRYPTION_KEY_VERSION 金鑰版本號 1..255（選填，預設 1）
//   GEMINI_MODEL                模型名稱（預設：gemini-helium）
//   PREVIOUS_DATA_URL           上次部署的加密資料網址（沿用未改動章節的密文題庫，大幅節省費用）
//   QUIZ_COLLECTIONS            要出題的資料庫名稱，逗號分隔（預設：教科書筆記,Guidelines）
//   QUIZ_MAX_PAGES              單次最多新產生幾篇（預設：20；其餘沿用快取，下次繼續補齊）
//   QUIZ_PER_PAGE               每篇產生幾題（預設：4）
//   QUIZ_FORCE=1                忽略快取，強制重新產生

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { pageText } from '../src/lib/extract.js';
import { decryptJSON, encryptJSON, importDataKey } from '../src/lib/crypto.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, '../public/data');
const API_KEY = process.env.GEMINI_API_KEY;
const ENC_KEY_B64 = process.env.DATA_ENCRYPTION_KEY;
const KEY_VERSION = Number(process.env.DATA_ENCRYPTION_KEY_VERSION || '1');
const MODEL = process.env.GEMINI_MODEL || 'gemini-helium';
const MODELS = (process.env.GEMINI_MODELS || `${MODEL},gemini-3.5-flash-lite`)
  .split(',').map((s) => s.trim()).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i);
const PREV = (process.env.PREVIOUS_DATA_URL || '').replace(/\/$/, '');
const TARGET_COLLS = (process.env.QUIZ_COLLECTIONS || '教科書筆記,Guidelines')
  .split(',').map((s) => s.trim()).filter(Boolean);
const MAX_PAGES = Math.max(1, +(process.env.QUIZ_MAX_PAGES || 12));
const PER_PAGE = Math.max(2, Math.min(15, +(process.env.QUIZ_PER_PAGE || 10)));
const FORCE = process.env.QUIZ_FORCE === '1' || process.env.QUIZ_FORCE === 'true';

if (!API_KEY) {
  console.log('ℹ️  未設定 GEMINI_API_KEY，略過 AI 臨床情境題產生。');
  process.exit(0);
}
if (!ENC_KEY_B64 || !ENC_KEY_B64.trim()) {
  console.error('❌ 缺少 DATA_ENCRYPTION_KEY（32-byte 金鑰的 base64 字串）。絕不回退成明文輸出。');
  process.exit(1);
}
if (!Number.isInteger(KEY_VERSION) || KEY_VERSION < 1 || KEY_VERSION > 255) {
  console.error(`❌ DATA_ENCRYPTION_KEY_VERSION 無效：${process.env.DATA_ENCRYPTION_KEY_VERSION}（須為 1..255 整數）`);
  process.exit(1);
}

const ai = new GoogleGenAI({ apiKey: API_KEY, httpOptions: { timeout: 90_000 } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (promise, ms, label) => {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} 逾時（>${ms / 1000}s）`)), ms); }),
  ]);
};
const isRateLimit = (err) => /429|rate limit|quota|resource_exhausted/i.test(err?.message || String(err));

const QUIZ_SCHEMA = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['single', 'multi'] },
          ctx: { type: 'string', description: '對應的小節或主題名稱' },
          question: { type: 'string', description: '完整臨床情境題幹（繁體中文＋常用英文醫學名詞）' },
          options: {
            type: 'array',
            items: { type: 'string' },
            description: '4 至 5 個選項（不含 A/B/C/D 前綴）',
          },
          answer: {
            type: 'array',
            items: { type: 'integer' },
            description: '正確選項的 0-based 索引陣列（single 為 1 個、multi 為 2–3 個）',
          },
          explanation: { type: 'string', description: '簡潔詳解，說明正解理由與主要干擾項為何不對' },
        },
        required: ['type', 'ctx', 'question', 'options', 'answer', 'explanation'],
      },
    },
  },
  required: ['questions'],
};

async function loadPrevBank(cryptoKey) {
  if (FORCE) return { pages: {} };
  try {
    let raw = null;
    if (PREV) {
      const r = await fetch(`${PREV}/quiz-bank.enc`);
      if (r.ok) raw = new Uint8Array(await r.arrayBuffer());
    }
    if (!raw) {
      raw = new Uint8Array(await fs.readFile(path.join(OUT, 'quiz-bank.enc')));
    }
    const { data } = await decryptJSON(raw, cryptoKey);
    return data && typeof data === 'object' ? data : { pages: {} };
  } catch {
    return { pages: {} };
  }
}

async function generateForPage(page, text, collTitle, modelName) {
  const snippet = text.slice(0, 14000);
  const minMulti = Math.max(1, Math.floor(PER_PAGE / 3));
  const prompt = [
    `你是一位台灣泌尿外科專科考試出題委員。請嚴格根據以下筆記內容，一次出 ${PER_PAGE} 題高品質「臨床情境題」（繁體中文，保留常見英文醫學專有名詞）。`,
    `要求：`,
    `1. 必須以真實感的臨床病人情境（年齡、性別、症狀、PSA／影像／病理／術後狀況等）切入，盡量平均涵蓋筆記中的不同重點章節與 Pitfalls，考驗鑑別診斷、檢查選擇、分期判讀或治療決策。`,
    `2. 題型混合：至少 ${minMulti} 題複選題（type: "multi"，2–3 個正解，題幹結尾加上「（複選）」），其餘為單選題（type: "single"，1 個正解）。`,
    `3. 每題提供 4 個選項（複選題可 4–5 個），干擾項需具臨床誘答力且長度相近，不可出現「以上皆是／以上皆非」。選項不要加 A. B. C. D. 前綴。`,
    `4. 正解與詳解必須完全符合以下筆記內容，不可杜撰筆記未支持的新結論。`,
    ``,
    `【資料庫】${collTitle}`,
    `【章節】${page.title}`,
    `【筆記內容】`,
    snippet,
  ].join('\n');

  const interaction = await withTimeout(
    ai.interactions.create({
      model: modelName,
      input: prompt,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: QUIZ_SCHEMA,
      },
    }),
    90_000,
    page.title,
  );

  const rawText = interaction.output_text;
  if (!rawText) throw new Error('Gemini 回傳空白內容');
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const parsed = JSON.parse(cleaned);
  const list = Array.isArray(parsed?.questions) ? parsed.questions : [];

  return list
    .map((q, i) => {
      if (!q?.question || !Array.isArray(q.options) || q.options.length < 4 || !Array.isArray(q.answer)) return null;
      const validAns = [...new Set(q.answer.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < q.options.length))].sort((a, b) => a - b);
      if (!validAns.length) return null;
      const type = q.type === 'multi' && validAns.length >= 2 ? 'multi' : 'single';
      const answer = type === 'single' ? [validAns[0]] : validAns;
      return {
        id: `ai:${page.id}:${i}`,
        source: 'ai',
        type,
        tag: type === 'multi' ? 'AI 情境複選' : 'AI 情境題',
        pid: page.id,
        pageTitle: page.title,
        jumpId: '',
        ctx: q.ctx || page.title,
        question: String(q.question).trim(),
        options: q.options.map((o) => String(o).replace(/^[A-Ea-e][.、)\s]+/, '').trim()),
        answer,
        explanation: String(q.explanation || '').trim(),
      };
    })
    .filter(Boolean);
}

async function saveBank(nextPages, activeModel, cryptoKey) {
  const out = {
    updatedAt: new Date().toISOString(),
    model: activeModel,
    pages: nextPages,
  };
  await fs.writeFile(
    path.join(OUT, 'quiz-bank.enc'),
    await encryptJSON(out, cryptoKey, { keyVersion: KEY_VERSION }),
  );
  // 確保不殘留舊版明文 quiz-bank.json
  await fs.unlink(path.join(OUT, 'quiz-bank.json')).catch(() => {});
}

async function main() {
  const t0 = Date.now();
  const cryptoKey = await importDataKey(ENC_KEY_B64, { usages: ['encrypt', 'decrypt'] });
  const { data: index } = await decryptJSON(await fs.readFile(path.join(OUT, 'index.enc')), cryptoKey);
  const collById = new Map(index.collections.map((c) => [c.id, c]));
  const prevBank = await loadPrevBank(cryptoKey);
  const nextPages = { ...(prevBank.pages || {}) };

  // 移除已不存在的頁面
  const validIds = new Set(index.pages.map((p) => p.id));
  for (const id of Object.keys(nextPages)) {
    if (!validIds.has(id)) delete nextPages[id];
  }

  const targets = index.pages.filter((p) => {
    const c = collById.get(p.cid);
    return c && TARGET_COLLS.includes(c.title);
  });

  let generated = 0;
  let reused = 0;
  let skipped = 0;
  let failed = 0;
  let modelIdx = 0;

  console.log(`🤖 AI 題庫同步（模型順序：${MODELS.join(' → ')}，每篇 ${PER_PAGE} 題，目標資料庫：${TARGET_COLLS.join('、')}，共 ${targets.length} 篇）`);

  for (const p of targets) {
    const cached = nextPages[p.id];
    if (!FORCE && cached && cached.lastEdited === p.lastEdited && Array.isArray(cached.questions) && cached.questions.length) {
      reused++;
      continue;
    }
    if (generated >= MAX_PAGES) {
      skipped++;
      continue;
    }
    if (modelIdx >= MODELS.length) {
      skipped++;
      continue;
    }
    let text = '';
    try {
      const { data: content } = await decryptJSON(await fs.readFile(path.join(OUT, 'pages', `${p.id}.enc`)), cryptoKey);
      text = pageText(content.blocks || []);
    } catch {
      continue;
    }
    if (text.length < 250) continue;

    const collTitle = collById.get(p.cid)?.title || '';
    let done = false;
    while (modelIdx < MODELS.length && !done) {
      const activeModel = MODELS[modelIdx];
      try {
        const qs = await generateForPage(p, text, collTitle, activeModel);
        if (qs.length) {
          nextPages[p.id] = { lastEdited: p.lastEdited, model: activeModel, questions: qs };
          generated++;
          // 每完成一篇就存檔，避免途中遇 429 或逾時白跑
          await saveBank(nextPages, activeModel, cryptoKey);
          console.log(`  ✅ ${p.title}：${qs.length} 題（${activeModel}）`);
        }
        done = true;
        await sleep(1000);
      } catch (e) {
        if (isRateLimit(e)) {
          console.warn(`  ⏳ ${activeModel} 達每日額度上限（429），${modelIdx + 1 < MODELS.length ? `自動切換至 ${MODELS[modelIdx + 1]}` : '停止本次產生並保留已完成的題庫'}`);
          modelIdx++;
        } else {
          failed++;
          console.warn(`  ⚠️ ${p.title} 出題失敗（${activeModel}）：${e.message}`);
          done = true;
        }
      }
    }
  }

  const activeModel = MODELS[Math.min(modelIdx, MODELS.length - 1)];
  await saveBank(nextPages, activeModel, cryptoKey);
  const totalQuestions = Object.values(nextPages).reduce((n, x) => n + (x.questions?.length || 0), 0);
  console.log(`\n✅ AI 題庫完成（AES-256-GCM 加密，keyVersion=${KEY_VERSION}）：本次新增 ${generated} 篇、沿用 ${reused} 篇、待下次補齊 ${skipped} 篇、失敗 ${failed} 篇（總題數 ${totalQuestions}，耗時 ${((Date.now() - t0) / 1000).toFixed(1)}s）`);
}

main().catch((e) => {
  console.error('❌ AI 題庫腳本錯誤：', e.message);
  process.exit(1);
});
