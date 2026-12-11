import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DATA_DIR_NAME, envVar } from '../shared/brand';
import { loadConfigFile, resolveDataDir, saveConfigFile } from './config-store';

const CONFIG_FILE = 'demo.json';
const loadConfig = (dir: string) => loadConfigFile(join(dir, CONFIG_FILE));
const saveConfig = (dir: string, input: unknown) => saveConfigFile(join(dir, CONFIG_FILE), input);

const tempDir = () => mkdtemp(join(tmpdir(), 'test-cfg-'));

describe('config-store', () => {
  it('数据目录：开发 vs 打包', () => {
    expect(resolveDataDir({ env: {}, devRoot: '/p', homeDir: '/h' })).toBe(join('/p', 'userData'));
    expect(resolveDataDir({ env: {}, homeDir: '/h' })).toBe(join('/h', DATA_DIR_NAME));
    expect(resolveDataDir({ env: { [envVar('DATA_DIR')]: '/d' }, devRoot: '/p', homeDir: '/h' })).toBe('/d');
  });

  it('无文件返回默认配置且不写盘', async () => {
    const dir = await tempDir();
    const r = await loadConfig(dir);
    expect(r.issue).toBeUndefined();
    expect(r.config.browser.viewport).toEqual({ width: 390, height: 844 });
    expect(await readdir(dir)).toEqual([]);
  });

  it('保存后读回一致，不留临时文件', async () => {
    const dir = join(await tempDir(), 'nested');
    const saved = await saveConfig(dir, {
      variables: [{ id: 'v1', name: '测试密码', value: 'p@ss', kind: 'secret' }],
    });
    expect((await loadConfig(dir)).config).toEqual(saved);
    expect(await readdir(dir)).toEqual([CONFIG_FILE]);
  });

  it('非法数据拒绝写入，原文件不变', async () => {
    const dir = await tempDir();
    await saveConfig(dir, {});
    const before = await readFile(join(dir, CONFIG_FILE), 'utf8');
    // 报错是可读的中文说明，带出错位置（界面顶部显示第一行）
    await expect(saveConfig(dir, { browser: { viewport: { width: -1, height: 1 } } })).rejects.toThrow(/^配置格式不符：\n.*\n.*browser\.viewport\.width/);
    expect(await readFile(join(dir, CONFIG_FILE), 'utf8')).toBe(before);
  });

  it('损坏的配置先备份再返回默认', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, CONFIG_FILE), '{ broken', 'utf8');
    const r = await loadConfig(dir);
    expect(r.issue).toMatch('不是合法 JSON');
    expect(r.backupPath).toBeDefined();
    expect(await readFile(r.backupPath!, 'utf8')).toBe('{ broken');
    expect((await readdir(dir)).includes(CONFIG_FILE)).toBe(false);
  });

  it('字段不合法同样备份并说明原因', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, CONFIG_FILE), JSON.stringify({ version: 99 }), 'utf8');
    const r = await loadConfig(dir);
    expect(r.issue).toMatch('格式不符');
    expect(r.config.version).toBe(1);
  });
});
