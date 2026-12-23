import { defineConfig } from 'vite';

// 使用相對路徑，部署到 GitHub Pages 子路徑（/Note-App/）也能正常運作
export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    rolldownOptions: {
      output: {
        // 把 Firebase 拆成獨立 vendor chunk，更新 App 時不必重抓整包 SDK
        manualChunks(id) {
          if (id.includes('node_modules/firebase') || id.includes('node_modules/@firebase')) {
            return 'firebase';
          }
        },
      },
    },
  },
});
