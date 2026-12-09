/**
 * 把 inject-script/index.ts 打包成 IIFE 字符串，作为虚拟模块 `virtual:inject-script` 供主进程注入页面。
 * electron-vite（主进程）与 vitest 共用。
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { build, type Plugin } from 'vite';

const ID = 'virtual:inject-script';
const RESOLVED = `\0${ID}`;
/** @param root 项目根目录（配置文件会被打包到别处，不能用本文件位置推算） */
export function injectScriptPlugin(root: string): Plugin {
  return {
    name: 'snoopy-inject-script',
    resolveId: (id) => (id === ID ? RESOLVED : undefined),
    async load(id) {
      if (id !== RESOLVED) return;
      for (const dir of ['inject-script', 'shared']) {
        for (const f of readdirSync(join(root, dir))) if (f.endsWith('.ts')) this.addWatchFile(join(root, dir, f));
      }
      const out = await build({
        configFile: false,
        logLevel: 'warn',
        build: {
          write: false,
          minify: true,
          lib: { entry: join(root, 'inject-script/index.ts'), formats: ['iife'], name: '__snoopyInject' },
        },
      });
      const output = (Array.isArray(out) ? out[0] : out) as { output: { code?: string }[] };
      const code = output.output[0]?.code;
      if (!code) throw new Error('注入脚本打包失败');
      return `export default ${JSON.stringify(code)};`;
    },
  };
}
