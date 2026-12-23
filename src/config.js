// 可自行調整的設定
export const config = {
  appName: '筆記本',
  // GitHub 專案，用於「立即同步」按鈕（開啟 GitHub Actions 手動執行頁）
  repo: 'alice880902-wan/Note-App',
  workflowFile: 'sync.yml',
  // 筆記中顏色代表的意義（顯示為圖例）。沒用到的顏色不會顯示。
  colorLegend: {
    blue: '檢查 · 數據',
    green: '治療 · 建議',
    red: '警示 · 陷阱',
    orange: '注意',
    purple: '機轉',
  },
  // 每次複習最多加入幾張新卡
  newCardsPerSession: 20,
  // 授權可登入查看筆記的 Google 帳號（小寫比對）
  authorizedEmails: [
    'a808r7@chimei.org.tw',    // 泌尿外科_蔡勝閔
    'mnmnmn1994@gmail.com',    // 謝佳駤醫師
    'ttim.com@gmail.com',      // 江亭易醫師
    'ym960813@gmail.com',      // 陳正宇醫師
    'lerpojbp002@gmail.com',   // 曾華緯醫師
    '0440lsda@gmail.com',      // 林仁傑醫師
    'alice880902@gmail.com',   // 鄭宛妤醫師
    'jameshot0115@gmail.com',  // 蔡悅文醫師
    'b101107093@tmu.edu.tw',   // 陳又瑄醫師
  ],
};
