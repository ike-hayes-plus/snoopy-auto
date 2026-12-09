import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import { injectScriptPlugin } from './build/inject-plugin.ts';

const r = (p: string) => resolve(import.meta.dirname, p);

export default defineConfig({
  main: {
    plugins: [injectScriptPlugin(import.meta.dirname)],
    build: { lib: { entry: r('electron/main.ts') } },
  },
  preload: {
    build: { lib: { entry: r('electron/preload.ts'), formats: ['cjs'] } },
  },
  renderer: {
    root: r('src'),
    plugins: [react(), tailwindcss()],
    build: { rollupOptions: { input: r('src/index.html') } },
  },
});
