# 📔 Note App：Notion 筆記閱讀與複習

把 Notion「各種筆記」自動同步成網頁 App，**電腦、手機都能看**，還能**加到手機主畫面、離線閱讀**。

- **自動同步**：GitHub Actions 每 2 小時從 Notion 抓一次，有改動的頁面才重抓
- **排版好讀**：「**標籤：** 內容」格式的條列會整理成分組小標題，彩色粗體字會顯示成螢光筆標記
- **重點模式**：淡化一般文字，只留粗體和顏色標記，適合快速複習
- **重點頁**：依章節自動整理所有顏色標記（藍：檢查／數據，綠：治療／建議，紅：警示）
- **閃卡複習**：Toggle、「標籤：內容」條列、表格的每一列、資料庫的「一句話結論」，都會自動變成閃卡，依記憶曲線安排複習時間
- **全文搜尋**、分類篩選、深色模式

## 🚀 第一次設定（約 5 分鐘）

### 1. 建立 Notion Integration

1. 打開 <https://www.notion.so/profile/integrations> → **New integration**
2. 名稱隨意（例如 `Note App`），類型選 **Internal**，按 Save
3. 在 **Capabilities** 只需勾選 **Read content**
4. 複製 **Internal Integration Secret**（`ntn_` 開頭）

### 2. 把筆記分享給 Integration

在 Notion 打開「**各種筆記**」頁面 → 右上角 **⋯** → **Connections** → 找到剛建立的 Integration 加入。
底下的資料庫和頁面會自動一起分享。

### 3. 把 Secret 存到 GitHub

GitHub 專案 → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**

- Name：`NOTION_TOKEN`
- Secret：貼上剛剛複製的 Secret

### 4. 執行第一次同步

GitHub 專案 → **Actions** → **Sync Notion & Deploy** → **Run workflow**。
完成後網址是：**https://alice880902-wan.github.io/Note-App/**

> 📱 用手機打開網址 → 分享選單 → **加入主畫面**，就會像一般 App 一樣出現在桌面。

## 🔄 同步怎麼運作

```
Notion ──(每 2 小時 / 手動)──▶ GitHub Actions ──▶ scripts/sync-notion.mjs ──▶ JSON ──▶ Vite build ──▶ GitHub Pages
```

- 只會重新抓「上次同步後有編輯過」的頁面，其他直接沿用；每週日做一次完整同步
- 想馬上看到更新：App 的「設定 → 立即同步」，或到 Actions 頁按 **Run workflow**
- 想同步其他頁面：在 GitHub **Settings → Variables** 新增 `NOTION_ROOT_IDS`，填入頁面 ID（逗號分隔），並記得把頁面分享給 Integration

> ⚠️ 專案和網站都是**公開**的，任何拿到網址的人都看得到筆記內容。

## 🛠 本機開發

```bash
npm install
NOTION_TOKEN=ntn_xxx npm run sync   # 抓資料到 public/data/
npm run dev                         # http://localhost:5173
```

| 檔案 | 用途 |
| --- | --- |
| `scripts/sync-notion.mjs` | 從 Notion API 抓資料、下載圖片、產生 JSON |
| `src/lib/extract.js` | 目錄、重點、閃卡、搜尋文字的擷取規則（同步與前端共用） |
| `src/render.js` | Notion 區塊 → HTML |
| `src/main.js` | 頁面路由與所有畫面 |
| `src/config.js` | 顏色圖例文字、每次新卡數量等設定 |
| `public/sw.js` | 離線快取 |

## ✍️ 在 Notion 怎麼寫，App 效果最好

| Notion 寫法 | App 中的效果 |
| --- | --- |
| `**標籤：** 內容` 條列 | 標籤變粗體術語；自動產生閃卡（正面＝標籤） |
| 只有 `**標籤：**`、底下有子項 | 變成分組小標題 |
| 彩色粗體字 | 螢光筆標記，收錄到「重點」頁 |
| Toggle | 閃卡（正面＝標題，背面＝內容） |
| 有表頭的表格 | 每一列一張閃卡 |
| 資料庫「一句話結論」欄位 | 顯示在卡片上，並產生閃卡 |
