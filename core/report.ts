/**
 * 运行报告：收集执行器的步骤结果与警告 / 错误日志，写出
 * - report.json：完整数据；
 * - report.html：单个文件，直接用浏览器打开（失败截图按相对路径引用，和报告放在同一目录下）；
 * - junit.xml：CI 通用的测试结果格式，每一步一个用例。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { APP_NAME } from '../shared/brand';
import type { LogEntry } from '../shared/ipc';
import type { ReportStatus, RunReport, StepResult } from '../shared/report';
import { lang, t } from '../shared/i18n';

/** 一次运行最多保留的步骤结果与日志条数（长时间循环的流程只留最近的） */
export const MAX_REPORT_STEPS = 5000;
const MAX_REPORT_LOGS = 1000;

export class ReportRecorder {
  private steps: StepResult[] = [];
  private logs: LogEntry[] = [];
  private omitted = 0;
  private failed = false;
  private readonly startedAt = Date.now();

  constructor(private readonly meta: Pick<RunReport, 'scheme' | 'flowId' | 'flow' | 'row'>) {}

  step(r: StepResult): void {
    if (r.outcome === 'failed') this.failed = true;
    this.steps.push(r);
    // 超出两成再成批丢弃，避免每步都搬动数组
    if (this.steps.length > MAX_REPORT_STEPS * 1.2) {
      const drop = this.steps.length - MAX_REPORT_STEPS;
      this.steps = this.steps.slice(drop);
      this.omitted += drop;
    }
  }

  log(entry: LogEntry): void {
    if (entry.level !== 'warn' && entry.level !== 'error') return;
    this.logs.push(entry);
    if (this.logs.length > MAX_REPORT_LOGS * 1.2) this.logs = this.logs.slice(-MAX_REPORT_LOGS);
  }

  /** 运行结束：stopped 为手动停止；error 为中止原因；否则按有没有失败的步骤判定通过与否 */
  finish(result: { stopped?: boolean; error?: string }): RunReport {
    const failed = result.error !== undefined || this.failed;
    const status: ReportStatus = result.stopped ? 'stopped' : failed ? 'failed' : 'passed';
    return {
      ...this.meta,
      startedAt: this.startedAt,
      endedAt: Date.now(),
      status,
      error: result.error,
      steps: [...this.steps],
      ...(this.omitted ? { omitted: this.omitted } : {}),
      logs: [...this.logs],
    };
  }
}

const statusText = (s: ReportStatus): string => ({ passed: t('通过', 'Passed'), failed: t('失败', 'Failed'), stopped: t('已停止', 'Stopped') })[s];
const outcomeText = (o: StepResult['outcome']): string =>
  ({ done: t('完成', 'Done'), failed: t('失败', 'Failed'), skipped: t('跳过', 'Skipped'), interrupted: t('中断', 'Interrupted') })[o];

export function summarize(steps: readonly StepResult[]): Record<StepResult['outcome'], number> {
  const n = { done: 0, failed: 0, skipped: 0, interrupted: 0 };
  for (const s of steps) n[s.outcome]++;
  return n;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const locale = () => (lang() === 'en' ? 'en-US' : 'zh-CN');
const time = (ms: number) => new Date(ms).toLocaleString(locale(), { hour12: false });
const secs = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;

/** 截图相对报告目录的路径（在报告目录外时用 file:// 绝对地址） */
function shotHref(dir: string, file: string): string {
  const rel = relative(dir, file);
  return rel.startsWith('..') ? `file://${file}` : rel.split(sep).map(encodeURIComponent).join('/');
}

const rowText = (row: Record<string, string>) =>
  Object.entries(row)
    .map(([k, v]) => `<b>${esc(k)}</b> ${esc(v)}`)
    .join('　');

function runSection(report: RunReport, dir: string, i: number, many: boolean): string {
  const n = summarize(report.steps);
  const rows = report.steps
    .map((s) => {
      const where = `${'　'.repeat(s.depth)}${s.depth ? `${esc(s.flow)} · ` : ''}${t(`第 ${s.index + 1} 步`, `Step ${s.index + 1}`)}`;
      const shot = s.screenshot ? `<a href="${esc(shotHref(dir, s.screenshot))}" target="_blank"><img src="${esc(shotHref(dir, s.screenshot))}" alt="${t('失败截图', 'Failure screenshot')}"></a>` : '';
      const reason = s.reason ? `<div class="reason">${esc(s.reason)}${s.continued ? t('（已继续）', ' (continued)') : ''}</div>` : '';
      return `<tr class="${s.outcome}"><td>${s.round}</td><td class="where">${where}</td><td>${esc(s.label)}${reason}${shot}</td><td><span class="tag">${outcomeText(s.outcome)}</span></td><td class="num">${secs(s.durationMs)}${s.attempts > 1 ? `<br><small>${t(`${s.attempts} 次`, `${s.attempts} attempts`)}</small>` : ''}</td></tr>`;
    })
    .join('\n');
  const logs = report.logs.length
    ? `<h3>${t('警告与错误', 'Warnings and errors')}</h3><ul class="logs">${report.logs.map((l) => `<li class="${l.level}"><time>${time(l.time)}</time> ${esc(l.message)}</li>`).join('')}</ul>`
    : '';
  const row = report.row ? `<p class="row">${t('数据：', 'Data: ')}${rowText(report.row)}</p>` : '';
  const omitted = report.omitted ? `<p class="meta">${t(`步骤太多，只列出最近 ${report.steps.length} 步（前面 ${report.omitted} 步未列出）`, `Too many steps: showing only the last ${report.steps.length} (${report.omitted} earlier steps omitted)`)}</p>` : '';
  return `<section id="run-${i + 1}">
<${many ? 'h2' : 'h1'}>${many ? `#${i + 1} ` : ''}${esc(report.flow)}<span class="status ${report.status}">${statusText(report.status)}</span></${many ? 'h2' : 'h1'}>
<p class="meta">${t(
    `方案「${esc(report.scheme)}」　${time(report.startedAt)} 开始，用时 ${secs(report.endedAt - report.startedAt)}`,
    `Scheme "${esc(report.scheme)}" · started ${time(report.startedAt)}, took ${secs(report.endedAt - report.startedAt)}`,
  )}</p>
${row}
${report.error ? `<p class="error">${esc(report.error)}</p>` : ''}
<p class="counts"><span>${t('完成', 'Done')} ${n.done}</span><span>${t('失败', 'Failed')} ${n.failed}</span><span>${t('跳过', 'Skipped')} ${n.skipped}</span>${n.interrupted ? `<span>${t('中断', 'Interrupted')} ${n.interrupted}</span>` : ''}</p>
${omitted}
<table><thead><tr><th>${t('轮', 'Round')}</th><th>${t('位置', 'Location')}</th><th>${t('步骤', 'Step')}</th><th>${t('结果', 'Result')}</th><th class="num">${t('用时', 'Duration')}</th></tr></thead><tbody>
${rows}
</tbody></table>
${logs}
</section>`;
}

/** 单个 HTML 文件；多次运行（数据驱动）时先列总览，再逐次列出 */
export function renderHtml(reports: readonly RunReport[], dir: string): string {
  const many = reports.length > 1;
  const failed = reports.filter((r) => r.status !== 'passed').length;
  const overall: ReportStatus = reports.some((r) => r.status === 'failed') ? 'failed' : reports.some((r) => r.status === 'stopped') ? 'stopped' : 'passed';
  const first = reports[0]!;
  const summary = many
    ? `<h1>${esc(first.flow)}<span class="status ${overall}">${statusText(overall)}</span></h1>
<p class="meta">${t(
        `方案「${esc(first.scheme)}」　共 ${reports.length} 次，通过 ${reports.length - failed}，未通过 ${failed}`,
        `Scheme "${esc(first.scheme)}" · ${reports.length} runs, ${reports.length - failed} passed, ${failed} not passed`,
      )}</p>
<table><thead><tr><th>#</th><th>${t('数据', 'Data')}</th><th>${t('结果', 'Result')}</th><th class="num">${t('用时', 'Duration')}</th></tr></thead><tbody>
${reports.map((r, i) => `<tr class="${r.status === 'passed' ? 'done' : r.status === 'failed' ? 'failed' : 'skipped'}"><td><a href="#run-${i + 1}">${i + 1}</a></td><td>${r.row ? rowText(r.row) : ''}${r.error ? `<div class="reason">${esc(r.error)}</div>` : ''}</td><td><span class="tag">${statusText(r.status)}</span></td><td class="num">${secs(r.endedAt - r.startedAt)}</td></tr>`).join('\n')}
</tbody></table>`
    : '';
  return `<!DOCTYPE html>
<html lang="${locale()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(first.flow)} · ${statusText(overall)}</title>
<style>
:root { color-scheme: light dark; --ok: #16a34a; --bad: #dc2626; --skip: #a3a3a3; --warn: #d97706; }
body { font: 14px/1.6 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; margin: 24px auto; max-width: 1100px; padding: 0 16px; }
h1 { font-size: 20px; margin: 0 0 4px; } h2 { font-size: 17px; margin: 36px 0 4px; } h3 { font-size: 15px; margin-top: 24px; }
section + section { border-top: 1px solid #8884; margin-top: 28px; }
.status { display: inline-block; padding: 2px 10px; border-radius: 4px; color: #fff; font-weight: 600; margin-left: 8px; }
.status.passed { background: var(--ok); } .status.failed { background: var(--bad); } .status.stopped { background: var(--skip); }
.meta, .row { color: #737373; margin: 4px 0; } .error { color: var(--bad); font-weight: 600; }
.counts span { margin-right: 16px; }
table { border-collapse: collapse; width: 100%; margin-top: 12px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #8884; vertical-align: top; }
th { font-weight: 600; color: #737373; } .num { text-align: right; white-space: nowrap; } .where { white-space: nowrap; color: #737373; }
.tag { padding: 1px 6px; border-radius: 3px; color: #fff; font-size: 12px; white-space: nowrap; }
.done .tag { background: var(--ok); } .failed .tag { background: var(--bad); } .skipped .tag { background: var(--skip); } .interrupted .tag { background: var(--warn); }
.failed td { background: #dc262612; } .reason { color: var(--bad); font-size: 13px; }
img { display: block; max-width: 360px; max-height: 240px; margin-top: 6px; border: 1px solid #8886; }
.logs { padding-left: 18px; } .logs .error { color: var(--bad); font-weight: normal; } .logs .warn { color: var(--warn); } time { color: #737373; }
</style></head><body>
${summary}
${reports.map((r, i) => runSection(r, dir, i, many)).join('\n')}
</body></html>
`;
}

const xmlEsc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

/** JUnit XML：每次运行一个测试套件、每一步一个用例；中止原因记在套件的 system-err 里，并单独记一个失败用例（没有步骤失败时） */
export function renderJunit(reports: readonly RunReport[]): string {
  const suites = reports.map((r, i) => {
    const name = `${r.flow}${r.row ? ` #${i + 1}` : ''}`;
    const cases = r.steps.map((s) => {
      const sub = s.depth ? `${s.flow} · ` : '';
      const caseName = t(`第 ${s.round} 轮 · ${sub}第 ${s.index + 1} 步 ${s.label}`, `Round ${s.round} · ${sub}Step ${s.index + 1} ${s.label}`);
      const body =
        s.outcome === 'failed'
          ? `<failure message="${xmlEsc(s.reason ?? t('失败', 'Failed'))}">${xmlEsc(s.reason ?? '')}${s.screenshot ? `\n${t('截图：', 'Screenshot: ')}${xmlEsc(s.screenshot)}` : ''}</failure>`
          : s.outcome === 'skipped' || s.outcome === 'interrupted'
            ? `<skipped message="${xmlEsc(s.reason ?? outcomeText(s.outcome))}"/>`
            : '';
      return `    <testcase classname="${xmlEsc(name)}" name="${xmlEsc(caseName)}" time="${(s.durationMs / 1000).toFixed(3)}">${body}</testcase>`;
    });
    const n = summarize(r.steps);
    let failures = n.failed;
    if (r.status === 'failed' && !n.failed) {
      failures++;
      cases.push(`    <testcase classname="${xmlEsc(name)}" name="${t('运行中止', 'Run aborted')}" time="0"><failure message="${xmlEsc(r.error ?? t('中止', 'Aborted'))}"/></testcase>`);
    }
    const props = r.row ? `\n    <properties>${Object.entries(r.row).map(([k, v]) => `<property name="${xmlEsc(k)}" value="${xmlEsc(v)}"/>`).join('')}</properties>` : '';
    const err = r.error ? `\n    <system-err>${xmlEsc(r.error)}</system-err>` : '';
    return `  <testsuite name="${xmlEsc(name)}" tests="${cases.length}" failures="${failures}" skipped="${n.skipped + n.interrupted}" time="${((r.endedAt - r.startedAt) / 1000).toFixed(3)}" timestamp="${new Date(r.startedAt).toISOString()}">${props}
${cases.join('\n')}${err}
  </testsuite>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="${APP_NAME}">\n${suites.join('\n')}\n</testsuites>\n`;
}

/** 写出 report.json（运行的数组）/ report.html / junit.xml */
export async function writeReport(dir: string, reports: readonly RunReport[]): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify(reports, null, 2));
  await writeFile(join(dir, 'report.html'), renderHtml(reports, dir));
  await writeFile(join(dir, 'junit.xml'), renderJunit(reports));
}
