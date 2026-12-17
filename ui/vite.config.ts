import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `ALEXANDARR=https://nas:7667 npm run dev` works against a running server.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 900 },
  server: { proxy: { '/api': { target: process.env.ALEXANDARR ?? 'https://localhost:7667', secure: false } } },
});
