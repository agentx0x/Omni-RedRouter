import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:20128',
      '/v1': 'http://127.0.0.1:20128',
      '/e': 'http://127.0.0.1:20128',
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
