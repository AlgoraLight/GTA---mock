import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// 默认产出单文件 HTML，便于直接打开；需要拆分资源时设置 NB_NO_SINGLEFILE=1
const singleFile = process.env.NB_NO_SINGLEFILE !== '1';

export default defineConfig({
  base: './',
  plugins: singleFile ? [viteSingleFile()] : [],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false,
  },
});
