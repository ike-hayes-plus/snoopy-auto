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
import { interpolate, resolveAccount, variablesFor } from '../shared/variables';
import type { SchemeFileData } from '../shared/scheme-file';
import { DialogGuard } from './browser/dialogs';
import { checkExit } from './browser/exit-check';
import { PageBridge } from './browser/page-bridge';
import { ScriptHost } from './browser/scripts';
import { launchChrome, type BrowserSession } from './browser/sessions';
import { NodeComputeHost } from './compute/node-host';
import { OcrEngine } from './ocr';
import type { DataRow } from './data-rows';
import { DatasetRouter } from './datasets';
import { ReportRecorder } from './report';
import { FlowRunner } from './runner/flow-runner';
import { RuntimeData } from './runtime-data';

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
  const list = base.flows.map((f) => (f.name ? `${f.name}（${f.id}）` : f.id)).join('、') || '（没有流程）';
  let flow;
  if (opts.flow === undefined) {
    if (own.length !== 1) throw new UsageError(`方案有 ${own.length} 个流程，用 --flow 指定运行哪个：${list}`);
    flow = own[0]!;
  } else {
    const byName = base.flows.filter((f) => f.name === opts.flow);
    flow = base.flows.find((f) => f.id === opts.flow) ?? (byName.length === 1 ? byName[0] : undefined);
    if (!flow) throw new UsageError(byName.length > 1 ? `有 ${byName.length} 个流程叫「${opts.flow}」，用 id 指定：${list}` : `没有流程「${opts.flow}」：${list}`);
  }

  let account: Account | null;
  if (opts.account !== undefined) {
    account = base.accounts.find((a) => a.name === opts.account) ?? base.accounts.find((a) => a.id === opts.account) ?? null;
    if (!account) throw new UsageError(`没有账号「${opts.account}」：${base.accounts.map((a) => a.name || a.id).join('、') || '（方案没有账号）'}`);
  } else account = resolveAccount(base.accounts, null);

  const names = new Set(base.variables.map(nameOf));
  const known = [...names].filter(Boolean).join('、') || '（方案没有变量）';
  for (const n of Object.keys(opts.vars ?? {})) if (!names.has(n)) throw new UsageError(`--var：没有变量「${n}」。方案里的变量：${known}`);
  const columns = new Set((opts.rows ?? []).flatMap((r) => Object.keys(r)));
  for (const n of columns) if (!names.has(n)) throw new UsageError(`数据文件的列「${n}」不是方案里的变量。方案里的变量：${known}`);

  const tree = callTree(base, flow.id);
  if (tree.error) throw new UsageError(tree.error);
  const blocking = blockingIssues(comp, tree.flowIds);
  if (blocking.length) throw new UsageError(`包的配置有问题：${blocking.map((i) => i.message).join('；')}`);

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
    const tagged = base.accounts.length && account ? { ...e, message: `[${account.name || '未命名账号'}] ${e.message}` } : e;
    recorder.log(tagged);
    opts.onLog(tagged);
  };
  const log = (level: LogLevel, message: string) => emit({ time: Date.now(), level, message });

  const data = new RuntimeData();
  const compute = new NodeComputeHost({ getData: () => data, getDatasets: () => datasets, log });
  const ocr = new OcrEngine(opts.ocrCacheDir, log);
  let session: BrowserSession | null = null;
  let scripts: ScriptHost | null = null;
  let dialogs: DialogGuard | null = null;

  const attach = async (s: BrowserSession) => {
    const bridge = await PageBridge.attach(s.page);
    dialogs = await DialogGuard.attach(s.page, bridge, () => config().dialogs, log);
    scripts = await ScriptHost.attach(s.page, bridge, log, data, () => datasets, account?.name ?? '');
    await s.seal();
    await scripts.syncAuto(config().scripts);
  };
  const open = async () => {
    const settings = config().browser;
    const plan = resolveNetwork(settings.network);
    if (settings.kind === 'builtin') log('info', '方案设置的是内置浏览器，命令行用本机 Chrome 运行');
    const s = await launchChrome(settings, { headless: opts.headless, seed: `${opts.file.name}/${account?.id ?? ''}`, proxy: plan.proxy, region: regionOf(plan, null) });
    session = s;
    log('info', `浏览器已启动（${settings.pageMode === 'h5' ? 'H5' : 'Web'} 模式，${settings.viewport.width}×${settings.viewport.height}${plan.proxy ? `，代理 ${plan.proxy.server}` : '，直连'}${opts.headless ? '，无窗口' : ''}）`);
    if (plan.checkUrl) {
      const exit = await checkExit(s, { ...plan, checkUrl: plan.checkUrl });
      data.set(NETWORK_DATA_KEY, { ok: true, proxy: plan.proxy?.server ?? null, ...exit, at: Date.now() });
      log('info', `出口 IP ${exit.ip}（${exit.country || '未知地区'}${exit.timezone ? `，${exit.timezone}` : ''}）`);
    }
    await attach(s);
    if (settings.url.trim()) {
      const r = interpolate(settings.url, config().variables);
      if (r.missing.length) throw new Error(`起始网址的变量未定义：${r.missing.join('、')}`);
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
        if (!s) throw new Error('浏览器未打开');
        const url = s.page.url();
        log('warn', `${reason}，正在恢复页面…`);
        if (!s.crashed) await s.kill();
        await s.recover(url);
        await attach(s);
        log('info', `页面已恢复：${s.page.url()}`);
      })().finally(() => (recovering = null))),
    getConfig: config,
    getAccountId: () => account?.id ?? null,
    switchAccount: async (id) => {
      const next = base.accounts.find((a) => a.id === id);
      if (!next) throw new Error(`账号不存在（${id}）`);
      await close();
      data.clear();
      account = next;
      await open();
    },
    compute: (job, timeoutMs, signal) => compute.run({ ...job, account: account?.name ?? '' }, timeoutMs, signal),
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
    const message = (e as Error).message.split('\n')[0] ?? '未知错误';
    if (opts.signal.aborted) return recorder.finish({ stopped: true });
    // 执行器中止时已记过日志；打开浏览器、出口检查等没开始运行的错误在这里记
    if (runner.getState().error === undefined) log('error', message);
    return recorder.finish({ error: runner.getState().error ?? message });
  } finally {
    opts.signal.removeEventListener('abort', stop);
    await close();
    compute.dispose();
    await ocr.dispose();
    data.dispose();
  }
}
