import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

/**
 * Main build: Manifest V3 background service worker (ESM) + side panel HTML page.
 * The content script is built separately (see vite.config.content.ts) because
 * MV3 content scripts must be single-file non-module bundles.
 */
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        'background/service-worker': fileURLToPath(
          new URL('./src/background/service-worker.ts', import.meta.url),
        ),
        sidepanel: fileURLToPath(new URL('./sidepanel.html', import.meta.url)),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
});
