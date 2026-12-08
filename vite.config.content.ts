import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

/**
 * Content script build: a single-file IIFE bundle.
 * Manifest V3 content scripts cannot be ES modules, so everything the content
 * entry needs (adapters, scanners, interaction engine) is inlined here.
 */
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    lib: {
      entry: fileURLToPath(new URL('./src/content/content-entry.ts', import.meta.url)),
      formats: ['iife'],
      name: 'FormPilotContent',
      fileName: () => 'content/content-entry.js',
    },
    rollupOptions: {
      external: [],
    },
  },
});
