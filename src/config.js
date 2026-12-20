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
};
