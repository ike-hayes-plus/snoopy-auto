import { defineConfig } from 'vitest/config';
import { injectScriptPlugin } from './build/inject-plugin.ts';

export default defineConfig({
  plugins: [injectScriptPlugin(import.meta.dirname)],
});
