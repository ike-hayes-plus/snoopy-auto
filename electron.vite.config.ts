import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import { injectScriptPlugin } from './build/inject-plugin.ts';

const r = (p: string) => resolve(import.meta.dirname, p);

export default defineConfig({
  main: {
    plugins: [injectScriptPlugin(import.meta.dirname)],
    // cli：命令行入口，用 Node 直接运行 out/main/cli.js；report：看板「分析」统计用的单独进程
    build: { lib: { entry: { main: r('electron/main.ts'), cli: r('core/cli.ts'), report: r('electron/report-process.ts') } } },
  },
  preload: {
    build: { lib: { entry: { preload: r('electron/preload.ts'), compute: r('electron/compute-preload.ts') }, formats: ['cjs'] } },
  },
  renderer: {
    root: r('src'),
    plugins: [react(), tailwindcss()],
    build: { rollupOptions: { input: r('src/index.html') } },
  },
});
