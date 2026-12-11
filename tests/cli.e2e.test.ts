/**
 * 命令行 run：用构建产物 out/main/cli.js 运行方案文件，检查退出码与报告。
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RunReport } from '../shared/report';
import { EXPORT_FORMAT } from '../shared/scheme-file';
import type { AppConfig } from '../shared/types';
import { demoConfig } from './fixtures/demo-config';
import { startFixtures, type FixtureServers } from './fixtures/server';
import { envVar } from '../shared/brand';
import { appEnv } from './helpers/app-env';

let fx: FixtureServers;
let dir: string;
beforeAll(async () => {
  fx = await startFixtures();
  dir = await mkdtemp(join(tmpdir(), 'test-cli-'));
});
afterAll(() => fx.close());

function cli(args: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, ['out/main/cli.js', ...args], { env: { ...appEnv({}), ...env }, timeout: 60_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? -1) : 0, out: stdout + stderr });
    });
  });
}

async function schemeFile(name: string, config: AppConfig): Promise<string> {
  const file = join(dir, `${name}.json`);
  await writeFile(file, JSON.stringify({ format: EXPORT_FORMAT, version: 1, name, config, packs: [] }));
  return file;
}

/** 登录后断言账号框的值等于 {{期望}}：用来造出通过和不通过的行 */
function loginCheck(host: string): AppConfig {
  const base = demoConfig(host);
  return {
    ...base,
    variables: [...base.variables, { id: 'v9', name: '期望', value: 'test_user_01', kind: 'text' }],
    flows: [
      {
        ...base.flows[0]!,
        id: 'check',
        name: '账号检查',
        steps: [
          base.flows[0]!.steps[0]!,
          base.flows[0]!.steps[1]!,
          { ...base.flows[0]!.steps[1]!, id: 'a1', type: 'assert', timeoutMs: 1000, condition: { kind: 'domText', componentId: 'user', read: 'value', attr: '', pattern: '{{期望}}', matchMode: 'equals', negate: false } },
        ] as AppConfig['flows'][number]['steps'],
      },
    ],
  };
}

/** 输出里的中文片段都应来自方案本身（流程名、步骤名等用户内容），其余文字是英文 */
function chineseNotFrom(text: string, ...sources: unknown[]): string[] {
  const own = JSON.stringify(sources);
  return [...new Set(text.match(/[\u4e00-\u9fff]+/g) ?? [])].filter((s) => !own.includes(s));
}

describe('英文', () => {
  it('用法说明、运行输出与报告都是英文', async () => {
    expect(chineseNotFrom((await cli([], { [envVar('LANG')]: 'en' })).out)).toEqual([]);
    const config = demoConfig(fx.host);
    const file = await schemeFile('演示', config);
    const report = join(dir, 'en');
    const r = await cli(['run', file, '--report', report], { [envVar('LANG')]: 'en' });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('Running flow "登录领奖"');
    expect(chineseNotFrom(r.out, config, '演示')).toEqual([]);
    for (const f of ['report.html', 'junit.xml']) expect(chineseNotFrom(await readFile(join(report, f), 'utf8'), config, '演示'), f).toEqual([]);
  }, 60_000);
});

describe('命令行 run', () => {
  it('通过：退出码 0，写出 HTML / JSON / JUnit 报告', async () => {
    const file = await schemeFile('演示', demoConfig(fx.host));
    const report = join(dir, 'r1');
    const r = await cli(['run', file, '--report', report]);
    expect(r.out).toContain('运行流程「登录领奖」');
    expect(r.code, r.out).toBe(0);
    const [run] = JSON.parse(await readFile(join(report, 'report.json'), 'utf8')) as RunReport[];
    expect(run).toMatchObject({ status: 'passed', flow: '登录领奖' });
    expect(run!.steps.map((s) => s.outcome)).toEqual(Array(8).fill('done'));
    expect(await readFile(join(report, 'junit.xml'), 'utf8')).toContain('tests="8" failures="0"');
    expect(await readFile(join(report, 'report.html'), 'utf8')).toContain('通过');
  }, 60_000);

  it('数据驱动：每行一次，变量取数据行的值；有一行不通过时退出码 1；--var-env 从环境变量取值', async () => {
    const file = await schemeFile('检查', loginCheck(fx.host));
    const data = join(dir, 'rows.csv');
    await writeFile(data, '测试账号,期望\nalice,alice\nbob,carol\n');
    const report = join(dir, 'r2');
    const r = await cli(['run', file, '--data', data, '--report', report]);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('共 2 次：通过 1，未通过 1');
    const runs = JSON.parse(await readFile(join(report, 'report.json'), 'utf8')) as RunReport[];
    expect(runs.map((x) => [x.row, x.status])).toEqual([
      [{ 测试账号: 'alice', 期望: 'alice' }, 'passed'],
      [{ 测试账号: 'bob', 期望: 'carol' }, 'failed'],
    ]);
    expect(runs[1]!.error).toContain('当前值「bob」');
    expect(runs[1]!.steps.at(-1)!.screenshot).toMatch(/\.png$/);
    expect((await readFile(join(report, 'junit.xml'), 'utf8')).match(/<testsuite /g)).toHaveLength(2);

    const env = await cli(['run', file, '--var', '测试账号=dave', '--var-env', '期望=TEST_EXPECT', '--report', join(dir, 'r3')], { TEST_EXPECT: 'dave' });
    expect(env.code, env.out).toBe(0);
  }, 90_000);

  it('用法或方案有问题时退出码 2，不开浏览器', async () => {
    const file = await schemeFile('检查2', loginCheck(fx.host));
    const flow = await cli(['run', file, '--flow', '不存在']);
    expect(flow.code).toBe(2);
    expect(flow.out).toContain('没有流程「不存在」：账号检查（check）');
    const data = join(dir, 'bad.csv');
    await writeFile(data, '用户名\nx\n');
    const col = await cli(['run', file, '--data', data]);
    expect(col.code).toBe(2);
    expect(col.out).toContain('数据文件的列「用户名」不是方案里的变量');
    expect((await cli(['run', file, '--var-env', '期望=TEST_NOT_SET'])).out).toContain('环境变量 TEST_NOT_SET 没有设置');
    expect((await cli(['run', file, '--nope'])).code).toBe(2);
    expect((await cli(['check'])).code).toBe(2);
  }, 60_000);
});
