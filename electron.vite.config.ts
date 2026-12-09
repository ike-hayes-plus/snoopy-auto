import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {
    build: { lib: { entry: resolve(import.meta.dirname, 'electron/main.ts') } },
  },
  preload: {
    build: {
      lib: { entry: resolve(import.meta.dirname, 'electron/preload.ts'), formats: ['cjs'] },
    },
  },
  renderer: {
    root: resolve(import.meta.dirname, 'src'),
    build: { rollupOptions: { input: resolve(import.meta.dirname, 'src/index.html') } },
  },
});
