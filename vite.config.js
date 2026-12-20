import { defineConfig } from 'vite';

// 使用相對路徑，部署到 GitHub Pages 子路徑（/Note-App/）也能正常運作
export default defineConfig({
  base: './',
  build: { target: 'es2020' },
});
