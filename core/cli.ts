/**
 * 命令行入口（用 Node 运行 out/main/cli.js，不需要 Electron）。用法见 usage()。
 */
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { APP_NAME, envVar } from '../shared/brand';
import { lang, langOf, parseLang, setLang, t } from '../shared/i18n';
import type { LogEntry } from '../shared/ipc';
import type { RunReport } from '../shared/report';
import { parseSchemeFile } from '../shared/scheme-file';
import { checkScheme } from '../shared/scheme-check';
import type { Pack } from '../shared/types';
import { resolveDataDir } from './config-store';
import { parseDataRows, type DataRow } from './data-rows';
import { readPackFolder } from './packs';
import { summarize, writeReport } from './report';
import { prepareRun, UsageError } from './scheme-run';

const usage = () =>
  t(
    `用法：
  check <方案文件> [--packs <目录>]
    检查方案文件：格式、合成包、引用、子流程调用关系、缺选择器。
    退出码：0 没有错误（可能有提示），1 有错误，2 用法不对或文件读不了。

  run <方案文件> [选项]
    用本机 Chrome 运行方案里的一个流程，写出运行报告（report.html、report.json、junit.xml）。
    --flow <id 或名称>      运行哪个流程；方案只有一个流程时可省略
    --account <名称>        用哪个账号的变量；默认第一个启用的账号
    --var <变量名=值>       覆盖变量，可重复
    --var-env <变量名=环境变量名>  从环境变量取值覆盖变量（密码别写在命令行里），可重复
    --data <文件>           数据驱动：CSV（首行为列名）或 JSON（对象数组），每行运行一次，列名为变量名
    --packs <目录>          方案文件没带的包，从本机的 packs 目录找
    --report <目录>         报告与失败截图放在哪里，默认 ./report
    --state <目录>          数据集存放目录，多次运行之间保留；默认每次用新的临时目录
    --headed                显示浏览器窗口（默认不显示）
    退出码：0 全部通过，1 有失败（断言不成立、步骤出错、中止），2 用法不对或方案有问题，130 被中断。
    计算脚本在 worker 线程里执行，没有应用里的进程隔离：只运行信任的方案。`,
    `Usage:
  check <scheme file> [--packs <dir>]
    Check a scheme file: format, composed packs, references, sub-flow calls, missing selectors.
    Exit codes: 0 no errors (there may be hints), 1 errors found, 2 wrong usage or unreadable file.

  run <scheme file> [options]
    Run one flow of the scheme in local Chrome and write a run report (report.html, report.json, junit.xml).
    --flow <id or name>     Which flow to run; can be omitted when the scheme has only one flow
    --account <name>        Whose account variables to use; defaults to the first enabled account
    --var <name=value>      Override a variable; repeatable
    --var-env <name=ENV_VAR>  Override a variable with an environment variable's value (keep passwords off the command line); repeatable
    --data <file>           Data-driven: CSV (first row is column names) or JSON (array of objects); runs once per row, columns are variable names
    --packs <dir>           Packs the scheme file doesn't include, looked up in a local packs folder
    --report <dir>          Where to put the report and failure screenshots; defaults to ./report
    --state <dir>           Where datasets are kept between runs; defaults to a new temporary folder each time
    --headed                Show the browser window (hidden by default)
    Exit codes: 0 all passed, 1 failures (assertion not met, step error, aborted), 2 wrong usage or scheme problems, 130 interrupted.
    Compute scripts run in a worker thread without the app's process isolation: only run schemes you trust.`,
  );

async function localPacks(dir: string): Promise<Pack[]> {
  const packs: Pack[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const r = await readPackFolder(join(dir, e.name));
    if ('pack' in r) packs.push(r.pack);
    else console.error(t(`跳过包文件夹 ${e.name}：${r.problem}`, `Skipping pack folder ${e.name}: ${r.problem}`));
  }
  return packs;
}

async function readScheme(file: string) {
  try {
    return parseSchemeFile(JSON.parse(await readFile(file, 'utf8')));
  } catch (e) {
    throw new UsageError(t(`${file}：${(e as Error).message}`, `${file}: ${(e as Error).message}`));
  }
}

async function check(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { packs: { type: 'string' } } });
  if (positionals.length !== 1) throw new UsageError(usage());
  const file = await readScheme(positionals[0]!);
  const issues = checkScheme(file, values.packs ? await localPacks(values.packs) : []);
  for (const x of issues) console.log(t(`${x.level === 'error' ? '错误' : '提示'}  ${x.where}：${x.message}`, `${x.level === 'error' ? 'Error' : 'Hint '}  ${x.where}: ${x.message}`));
  const errors = issues.filter((x) => x.level === 'error').length;
  const hints = issues.length - errors;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  console.log(
    errors
      ? t(`有 ${errors} 个错误，${hints} 个提示`, `${plural(errors, 'error')}, ${plural(hints, 'hint')}`)
      : t(
          `没有错误${issues.length ? `，${issues.length} 个提示` : ''}：方案「${file.name}」可以导入`,
          `No errors${issues.length ? `, ${plural(issues.length, 'hint')}` : ''}: scheme "${file.name}" can be imported`,
        ),
  );
  return errors ? 1 : 0;
}

/** 名=值 列表；valueOf 把等号右边转成取值 */
function pairs(list: readonly string[] | undefined, flag: string, valueOf: (raw: string) => string = (v) => v): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of list ?? []) {
    const i = item.indexOf('=');
    if (i <= 0) throw new UsageError(t(`${flag} 应写成 名=值：${item}`, `${flag} should be name=value: ${item}`));
    out[item.slice(0, i).trim()] = valueOf(item.slice(i + 1));
  }
  return out;
}

const levelText = (l: LogEntry['level']) => ({ debug: '      ', info: '      ', warn: t('警告  ', 'Warn  '), error: t('错误  ', 'Error ') })[l];
const clock = (ms: number) => new Date(ms).toLocaleTimeString(lang() === 'en' ? 'en-US' : 'zh-CN', { hour12: false });
/** 等待通过、跳过这类细节不打印，要查看报告里每一步的结果 */
const printLog = (e: LogEntry) => e.level !== 'debug' && (e.level === 'error' ? console.error : console.log)(`${clock(e.time)} ${levelText(e.level)}${e.message}`);

const statusText = (s: RunReport['status']) => ({ passed: t('通过', 'Passed'), failed: t('失败', 'Failed'), stopped: t('已停止', 'Stopped') })[s];

function summaryLine(r: RunReport, i: number, many: boolean): string {
  const n = summarize(r.steps);
  const row = r.row ? `  ${Object.entries(r.row).map(([k, v]) => `${k}=${v}`).join(' ').slice(0, 80)}` : '';
  const counts = t(
    `完成 ${n.done}，失败 ${n.failed}，跳过 ${n.skipped}${n.interrupted ? `，中断 ${n.interrupted}` : ''}`,
    `done ${n.done}, failed ${n.failed}, skipped ${n.skipped}${n.interrupted ? `, interrupted ${n.interrupted}` : ''}`,
  );
  const secs = ((r.endedAt - r.startedAt) / 1000).toFixed(1);
  return `${many ? `#${i + 1} ` : ''}${statusText(r.status)}  ${t(`${counts}，用时 ${secs}s`, `${counts}, took ${secs}s`)}${row}${r.error ? `\n    ${r.error}` : ''}`;
}

async function run(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      flow: { type: 'string' },
      account: { type: 'string' },
      var: { type: 'string', multiple: true },
      'var-env': { type: 'string', multiple: true },
      data: { type: 'string' },
      packs: { type: 'string' },
      report: { type: 'string', default: 'report' },
      state: { type: 'string' },
      headed: { type: 'boolean', default: false },
    },
  });
  if (positionals.length !== 1) throw new UsageError(usage());
  const file = await readScheme(positionals[0]!);
  const vars = {
    ...pairs(values.var, '--var'),
    ...pairs(values['var-env'], '--var-env', (env) => {
      const v = process.env[env];
      if (v === undefined) throw new UsageError(t(`--var-env：环境变量 ${env} 没有设置`, `--var-env: environment variable ${env} is not set`));
      return v;
    }),
  };
  let rows: DataRow[] | undefined;
  if (values.data) {
    try {
      rows = parseDataRows(values.data, await readFile(values.data, 'utf8'));
    } catch (e) {
      throw new UsageError(t(`${values.data}：${(e as Error).message}`, `${values.data}: ${(e as Error).message}`));
    }
  }
  const reportDir = resolve(values.report);
  const stateDir = values.state ? resolve(values.state) : await mkdtemp(join(tmpdir(), `${APP_NAME}-state-`));

  // 第一次 Ctrl+C 停止运行并写出报告，第二次直接退出
  const abort = new AbortController();
  const onSigint = () => {
    if (abort.signal.aborted) process.exit(130);
    console.error(t('\n正在停止…（再按一次 Ctrl+C 直接退出）', '\nStopping… (press Ctrl+C again to quit immediately)'));
    abort.abort();
  };
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigint);

  const done: RunReport[] = [];
  const prepared = prepareRun({
    file,
    localPacks: values.packs ? await localPacks(values.packs) : [],
    flow: values.flow,
    account: values.account,
    vars,
    rows,
    headless: !values.headed,
    reportDir,
    stateDir,
    ocrCacheDir: join(resolveDataDir({ env: process.env, homeDir: homedir() }), 'ocr'),
    signal: abort.signal,
    onLog: printLog,
    onRun: async (r, i) => {
      done.push(r);
      // 每次运行完都写一遍，中途被杀也留下已完成的部分
      await writeReport(reportDir, done);
      if (rows) console.log(`\n${summaryLine(r, i, true)}\n`);
    },
  });
  const total = rows?.length ?? 1;
  const accountName = prepared.account ? prepared.account.name || prepared.account.id : '';
  console.log(
    t(
      `运行流程「${prepared.flowName}」${prepared.account ? `，账号「${accountName}」` : ''}${total > 1 ? `，共 ${total} 行数据` : ''}`,
      `Running flow "${prepared.flowName}"${prepared.account ? `, account "${accountName}"` : ''}${total > 1 ? `, ${total} data rows` : ''}`,
    ),
  );
  const reports = await prepared.run();
  console.log('');
  if (total > 1) {
    const passed = reports.filter((r) => r.status === 'passed').length;
    console.log(
      t(
        `共 ${total} 次：通过 ${passed}，未通过 ${reports.length - passed}${reports.length < total ? `，没运行 ${total - reports.length}` : ''}`,
        `${total} runs: ${passed} passed, ${reports.length - passed} not passed${reports.length < total ? `, ${total - reports.length} not run` : ''}`,
      ),
    );
  } else if (reports[0]) console.log(summaryLine(reports[0], 0, false));
  console.log(t(`报告：${join(reportDir, 'report.html')}`, `Report: ${join(reportDir, 'report.html')}`));
  if (abort.signal.aborted) return 130;
  return reports.every((r) => r.status === 'passed') ? 0 : 1;
}

async function main(argv: string[]): Promise<number> {
  const env = process.env;
  setLang(parseLang(env[envVar('LANG')]) ?? langOf(env.LC_ALL || env.LC_MESSAGES || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale));
  const [cmd, ...rest] = argv;
  try {
    if (cmd === 'check') return await check(rest);
    if (cmd === 'run') return await run(rest);
    throw new UsageError(usage());
  } catch (e) {
    // parseArgs 的未知选项、缺参数等错误
    if (e instanceof UsageError || (e as NodeJS.ErrnoException).code?.startsWith('ERR_PARSE_ARGS')) {
      console.error((e as Error).message);
      return 2;
    }
    throw e;
  }
}

void main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e);
    process.exit(2);
  },
);
