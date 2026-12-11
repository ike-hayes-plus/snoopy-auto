import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { StepResult } from '../shared/report';
import { renderJunit, ReportRecorder, writeReport } from './report';

const step = (over: Partial<StepResult>): StepResult => ({
  flowId: 'f',
  flow: '登录',
  depth: 0,
  round: 1,
  index: 0,
  stepId: 's',
  type: 'click',
  label: '点登录',
  outcome: 'done',
  startedAt: 0,
  durationMs: 120,
  attempts: 1,
  ...over,
});

describe('运行报告', () => {
  it('判定：全部完成为通过；有失败（含失败但继续）或中止为失败；手动停止为已停止；只收警告与错误日志', () => {
    const meta = { scheme: '演示', flowId: 'f', flow: '登录' };
    const ok = new ReportRecorder(meta);
    ok.step(step({}));
    ok.step(step({ outcome: 'skipped', reason: '已停用' }));
    ok.log({ time: 1, level: 'info', message: '开始' });
    ok.log({ time: 2, level: 'warn', message: '慢' });
    const r = ok.finish({});
    expect(r.status).toBe('passed');
    expect(r.logs.map((l) => l.message)).toEqual(['慢']);

    const soft = new ReportRecorder(meta);
    soft.step(step({ outcome: 'failed', continued: true, reason: '文字不符' }));
    expect(soft.finish({}).status).toBe('failed');
    expect(new ReportRecorder(meta).finish({ error: '步骤 2 失败' }).status).toBe('failed');
    expect(new ReportRecorder(meta).finish({ stopped: true, error: 'x' }).status).toBe('stopped');
  });

  it('写出 JSON、HTML（转义、截图相对路径）与 JUnit XML', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'snoopy-report-'));
    const rec = new ReportRecorder({ scheme: '<演示>', flowId: 'f', flow: '登录', row: { 账号: 'a&b' } });
    rec.step(step({}));
    rec.step(step({ index: 1, label: '看到<欢迎>', type: 'assert', outcome: 'failed', reason: '没看到 "欢迎"', screenshot: join(dir, 'shots', '1.png'), attempts: 3 }));
    const report = rec.finish({ error: '第 2 步失败' });
    await writeReport(dir, report);

    expect(JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'))).toMatchObject({ status: 'failed', steps: [{ outcome: 'done' }, { outcome: 'failed', attempts: 3 }] });
    const html = await readFile(join(dir, 'report.html'), 'utf8');
    expect(html).toContain('看到&lt;欢迎&gt;');
    expect(html).toContain('方案「&lt;演示&gt;」');
    expect(html).toContain('src="shots/1.png"');
    expect(html).not.toContain('<欢迎>');

    const xml = await readFile(join(dir, 'junit.xml'), 'utf8');
    expect(xml).toContain('<testsuite name="登录 #1" tests="2" failures="1" skipped="0"');
    expect(xml).toContain('<failure message="没看到 &quot;欢迎&quot;">');
    expect(xml).toContain('<property name="账号" value="a&amp;b"/>');
  });

  it('JUnit：中止但没有失败的步骤时（如浏览器打不开）补一个失败用例', () => {
    const rec = new ReportRecorder({ scheme: 's', flowId: 'f', flow: '登录' });
    const xml = renderJunit([rec.finish({ error: '浏览器未打开' })]);
    expect(xml).toContain('tests="1" failures="1"');
    expect(xml).toContain('name="运行中止"');
  });
});
