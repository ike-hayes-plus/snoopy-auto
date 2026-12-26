/**
 * 不经界面运行方案里的一个流程（命令行 run 用）：用本机 Chrome 打开会话，挂上与应用相同的页面级功能
 * （原生弹窗处理、页面脚本、反检测收尾），按网络设置配代理并检查出口，计算脚本在 worker 线程里执行。
 *
 * 变量取值的优先级：数据行 > --var > 账号的覆盖值 > 方案里的值。每个数据行各开一次浏览器、各自一份运行数据；
 * 数据集在多次运行间共用（存在 stateDir 下）。
 */
import { join } from 'node:path';
import type { LogEntry, LogLevel } from '../shared/ipc';
import { regionOf, resolveNetwork } from '../shared/network';
import { blockingIssues, callTree, composeConfig, datasetOwners, packOf } from '../shared/packs';
import type { RunReport } from '../shared/report';
import { NETWORK_DATA_KEY, type Account, type AppConfig, type Pack, type Variable } from '../shared/types';
import { accountLabel, loginProblem } from '../shared/accounts';
import { interpolate, resolveAccount, variablesFor } from '../shared/variables';
import type { SchemeFileData } from '../shared/scheme-file';
import { DialogGuard } from './browser/dialogs';
import { checkExit } from './browser/exit-check';
import { PageBridge } from './browser/page-bridge';
import { ScriptHost } from './browser/scripts';
import { launchChrome, type BrowserSession } from './browser/sessions';
import { AutoCompute } from './compute/auto-compute';
import { NodeComputeHost } from './compute/node-host';
import { OcrEngine } from './ocr';
import type { DataRow } from './data-rows';
import { DatasetRouter } from './datasets';
import { ReportRecorder } from './report';
import { FlowRunner } from './runner/flow-runner';
import { RuntimeData } from './runtime-data';
import { t } from '../shared/i18n';

/** 方案、参数有问题，没开始运行 */
export class UsageError extends Error {}

export interface RunOptions {
  file: SchemeFileData;
  /** 本机的包（方案文件没带的） */
  localPacks?: readonly Pack[];
  /** 流程 id 或名称；方案只有一个流程（不算包里的）时可省略 */
  flow?: string;
  /** 账号名或 id；省略时用第一个启用的账号 */
  account?: string;
  /** 变量名 → 值 */
  vars?: Readonly<Record<string, string>>;
  /** 数据行：每行运行一次，列名为变量名 */
  rows?: readonly DataRow[];
  headless: boolean;
  /** 失败截图放在这里的 shots 子目录 */
  reportDir: string;
  /** 数据集目录 */
  stateDir: string;
  /** 文字识别模型的缓存目录 */
  ocrCacheDir: string;
  signal: AbortSignal;
  onLog(e: LogEntry): void;
  /** 每次运行结束 */
  onRun?(report: RunReport, index: number): void | Promise<void>;
}

export interface PreparedRun {
  config: AppConfig;
  flowId: string;
  flowName: string;
  account: Account | null;
  run(): Promise<RunReport[]>;
}

const nameOf = (v: Variable) => v.name.trim();

/** 检查参数并准备运行；方案或参数有问题时抛 UsageError */
export function prepareRun(opts: RunOptions): PreparedRun {
  const { file } = opts;
  const packs = [...file.packs, ...(opts.localPacks ?? []).filter((p) => !file.packs.some((q) => q.id === p.id))];
  const comp = composeConfig(
    file.config,
    packs.map((pack) => ({ pack, revision: 1 })),
  );
  const base = comp.config;

  const own = base.flows.filter((f) => packOf(f.id) === null);
  const list = base.flows.map((f) => (f.name ? t(`${f.name}（${f.id}）`, `${f.name} (${f.id})`) : f.id)).join(t('、', ', ')) || t('（没有流程）', '(no flows)');
  let flow;
  if (opts.flow === undefined) {
    if (own.length !== 1) throw new UsageError(t(`方案有 ${own.length} 个流程，用 --flow 指定运行哪个：${list}`, `The scheme has ${own.length} flow${own.length === 1 ? '' : 's'}; use --flow to pick one: ${list}`));
    flow = own[0]!;
  } else {
    const byName = base.flows.filter((f) => f.name === opts.flow);
    flow = base.flows.find((f) => f.id === opts.flow) ?? (byName.length === 1 ? byName[0] : undefined);
    if (!flow) {
      throw new UsageError(
        byName.length > 1
          ? t(`有 ${byName.length} 个流程叫「${opts.flow}」，用 id 指定：${list}`, `${byName.length} flows are named "${opts.flow}"; specify one by id: ${list}`)
          : t(`没有流程「${opts.flow}」：${list}`, `No flow "${opts.flow}": ${list}`),
      );
    }
  }

  let account: Account | null;
  if (opts.account !== undefined) {
    account = base.accounts.find((a) => accountLabel(a, base.variables) === opts.account) ?? base.accounts.find((a) => a.id === opts.account) ?? null;
    if (!account) {
      const all = base.accounts.map((a) => accountLabel(a, base.variables)).join(t('、', ', ')) || t('（方案没有账号）', '(the scheme has no accounts)');
      throw new UsageError(t(`没有账号「${opts.account}」：${all}`, `No account "${opts.account}": ${all}`));
    }
  } else account = resolveAccount(base.accounts, null);

  const names = new Set(base.variables.map(nameOf));
  const known = [...names].filter(Boolean).join(t('、', ', ')) || t('（方案没有变量）', '(the scheme has no variables)');
  for (const n of Object.keys(opts.vars ?? {})) {
    if (!names.has(n)) throw new UsageError(t(`--var：没有变量「${n}」。方案里的变量：${known}`, `--var: no variable "${n}". Variables in the scheme: ${known}`));
  }
  const columns = new Set((opts.rows ?? []).flatMap((r) => Object.keys(r)));
  for (const n of columns) {
    if (!names.has(n)) throw new UsageError(t(`数据文件的列「${n}」不是方案里的变量。方案里的变量：${known}`, `Column "${n}" in the data file is not a variable in the scheme. Variables in the scheme: ${known}`));
  }

  const tree = callTree(base, flow.id);
  if (tree.error) throw new UsageError(tree.error);
  const blocking = blockingIssues(comp, tree.flowIds);
  if (blocking.length) throw new UsageError(t(`包的配置有问题：${blocking.map((i) => i.message).join('；')}`, `Pack configuration problems: ${blocking.map((i) => i.message).join('; ')}`));

  const datasets = new DatasetRouter(join(opts.stateDir, 'datasets'));
  datasets.setRouting({ schemeId: 'scheme', owners: datasetOwners(comp.packs), packNames: new Map(comp.packs.map((p) => [p.pack.id, p.pack.name || p.pack.id])) });

  const flowId = flow.id;
  const flowName = flow.name || flow.id;
  return {
    config: base,
    flowId,
    flowName,
    account,
    async run() {
      const reports: RunReport[] = [];
      const rows = opts.rows?.length ? opts.rows : [undefined];
      for (const [i, row] of rows.entries()) {
        if (opts.signal.aborted) break;
        const report = await runOnce({ opts, base, flowId, flowName, account, row, datasets });
        reports.push(report);
        await opts.onRun?.(report, i);
      }
      return reports;
    },
  };
}

interface Once {
  opts: RunOptions;
  base: AppConfig;
  flowId: string;
  flowName: string;
  account: Account | null;
  row: DataRow | undefined;
  datasets: DatasetRouter;
}

async function runOnce({ opts, base, flowId, flowName, account: initial, row, datasets }: Once): Promise<RunReport> {
  const recorder = new ReportRecorder({ scheme: opts.file.name, flowId, flow: flowName, ...(row ? { row } : {}) });
  let account = initial;
  const overrides = { ...opts.vars, ...row };
  // 执行器靠对象引用判断配置有没有变：同一账号返回同一对象
  const configs = new Map<string, AppConfig>();
  const config = (): AppConfig => {
    const key = account?.id ?? '';
    let cfg = configs.get(key);
    if (!cfg) {
      const variables = variablesFor(base.variables, account).map((v) => (nameOf(v) in overrides ? { ...v, value: overrides[nameOf(v)]! } : v));
      cfg = { ...base, variables };
      configs.set(key, cfg);
    }
    return cfg;
  };
  const emit = (e: LogEntry) => {
    const tagged = base.accounts.length && account ? { ...e, message: `[${accountLabel(account, base.variables)}] ${e.message}` } : e;
    recorder.log(tagged);
    opts.onLog(tagged);
  };
  const log = (level: LogLevel, message: string) => emit({ time: Date.now(), level, message });

  const data = new RuntimeData();
  /** 脚本打开了观察模式：到这次运行结束为止 */
  let observed = false;
  const observe = () => {
    if (observed || base.observeMode) return;
    observed = true;
    log('info', t('观察模式已开启，立即生效：受它控制的步骤不再执行', 'Observe mode is on, effective immediately: the steps it controls no longer run'));
  };
  const deps = { getData: () => data, getDatasets: () => datasets, log, observe };
  const compute = new NodeComputeHost(deps);
  const autoHost = new NodeComputeHost(deps);
  const auto = new AutoCompute(data, { getConfig: config, run: (job, timeoutMs) => autoHost.run({ ...job, account: accountLabel(account, base.variables) }, timeoutMs), log });
  const ocr = new OcrEngine(opts.ocrCacheDir, log);
  let session: BrowserSession | null = null;
  let scripts: ScriptHost | null = null;
  let dialogs: DialogGuard | null = null;

  const attach = async (s: BrowserSession) => {
    const bridge = await PageBridge.attach(s.page);
    dialogs = await DialogGuard.attach(s.page, bridge, () => config().dialogs, log);
    scripts = await ScriptHost.attach(s.page, bridge, log, data, () => datasets, accountLabel(account, base.variables));
    await s.seal();
    await scripts.syncAuto(config().scripts);
  };
  const open = async () => {
    const settings = config().browser;
    const plan = resolveNetwork(settings.network);
    if (settings.kind === 'builtin') log('info', t('方案设置的是内置浏览器，命令行用本机 Chrome 运行', 'The scheme is set to the built-in browser; the command line runs it in local Chrome'));
    const s = await launchChrome(settings, { headless: opts.headless, seed: `${opts.file.name}/${account?.id ?? ''}`, proxy: plan.proxy, region: regionOf(plan, null) });
    session = s;
    const mode = settings.pageMode === 'h5' ? 'H5' : 'Web';
    const size = `${settings.viewport.width}×${settings.viewport.height}`;
    log(
      'info',
      t(
        `浏览器已启动（${mode} 模式，${size}${plan.proxy ? `，代理 ${plan.proxy.server}` : '，直连'}${opts.headless ? '，无窗口' : ''}）`,
        `Browser started (${mode} mode, ${size}${plan.proxy ? `, proxy ${plan.proxy.server}` : ', direct'}${opts.headless ? ', headless' : ''})`,
      ),
    );
    if (plan.checkUrl) {
      const exit = await checkExit(s, { ...plan, checkUrl: plan.checkUrl });
      data.set(NETWORK_DATA_KEY, { ok: true, proxy: plan.proxy?.server ?? null, ...exit, at: Date.now() });
      log(
        'info',
        t(
          `出口 IP ${exit.ip}（${exit.country || '未知地区'}${exit.timezone ? `，${exit.timezone}` : ''}）`,
          `Exit IP ${exit.ip} (${exit.country || 'unknown region'}${exit.timezone ? `, ${exit.timezone}` : ''})`,
        ),
      );
    }
    await attach(s);
    if (settings.url.trim()) {
      const r = interpolate(settings.url, config().variables);
      if (r.missing.length) throw new Error(t(`起始网址的变量未定义：${r.missing.join('、')}`, `Undefined variables in the start URL: ${r.missing.join(', ')}`));
      await s.page.goto(r.text, { waitUntil: 'domcontentloaded' });
    }
  };
  const close = async () => {
    const s = session;
    session = null;
    scripts = null;
    dialogs = null;
    await s?.close().catch(() => undefined);
  };
  let recovering: Promise<void> | null = null;

  const runner = new FlowRunner({
    getSession: () => session,
    getScriptHost: () => scripts,
    getDialogs: () => dialogs,
    getData: () => data,
    recoverPage: (reason) =>
      (recovering ??= (async () => {
        const s = session;
        if (!s) throw new Error(t('浏览器未打开', 'Browser is not open'));
        const url = s.page.url();
        log('warn', t(`${reason}，正在恢复页面…`, `${reason}; recovering the page…`));
        if (!s.crashed) await s.kill();
        await s.recover(url);
        await attach(s);
        log('info', t(`页面已恢复：${s.page.url()}`, `Page recovered: ${s.page.url()}`));
      })().finally(() => (recovering = null))),
    getConfig: config,
    validate: (id) => loginProblem(config(), account, callTree(config(), id).flowIds),
    forceObserve: () => observed,
    getAccountId: () => account?.id ?? null,
    switchAccount: async (id) => {
      const next = base.accounts.find((a) => a.id === id);
      if (!next) throw new Error(t(`账号不存在（${id}）`, `Account not found (${id})`));
      await close();
      data.clear();
      account = next;
      await open();
    },
    compute: (job, timeoutMs, signal) => compute.run({ ...job, account: accountLabel(account, base.variables) }, timeoutMs, signal),
    ocr: (png, mode) => ocr.read(png, mode),
    screenshotDir: join(opts.reportDir, 'shots'),
    onLog: emit,
    onState: () => undefined,
    onStep: (r) => recorder.step(r),
    noHumanResume: true,
  });

  const stop = () => void runner.stop();
  opts.signal.addEventListener('abort', stop);
  try {
    await open();
    if (opts.signal.aborted) return recorder.finish({ stopped: true });
    await runner.start(flowId);
    return recorder.finish({ stopped: opts.signal.aborted });
  } catch (e) {
    const message = (e as Error).message.split('\n')[0] ?? t('未知错误', 'Unknown error');
    if (opts.signal.aborted) return recorder.finish({ stopped: true });
    // 执行器中止时已记过日志；打开浏览器、出口检查等没开始运行的错误在这里记
    if (runner.getState().error === undefined) log('error', message);
    return recorder.finish({ error: runner.getState().error ?? message });
  } finally {
    opts.signal.removeEventListener('abort', stop);
    await close();
    await auto.idle();
    compute.dispose();
    autoHost.dispose();
    await ocr.dispose();
    data.dispose();
  }
}
