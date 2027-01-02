/**
 * 界面状态：配置（界面为准，自动保存到主进程）、浏览器/执行器状态、组件就绪状态、采集流程。
 */
import { RESEARCH_OFF, type ResearchState } from '../shared/research';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { patched, type ConfigPatch } from '../shared/config-patch';
import type { BrowserState, DataEntryView, DatasetInfo, LoadConfigResult, LogEntry, RunnerState, WorkspaceState } from '../shared/ipc';
import type { ComponentStatuses, OverlayEvent, PickMode } from '../shared/overlay';
import { t } from '../shared/i18n';
import { composeConfig, configToPack, packOf, packToConfig, prefixed, type Composition } from '../shared/packs';
import type { AppConfig, PackInfo } from '../shared/types';
import { api, errorText } from './lib/api';
import { openDashboardWindow } from './lib/dashboard-window';
import { newDom, newRegion, pathOf } from './lib/factory';
import { addLogs } from './lib/log-store';
import { applyRecorded, startRecording } from './lib/recording';
import { usePage, type Page } from './lib/use-page';

const SAVE_DEBOUNCE_MS = 300;

/** 当前采集的用途：新建，或回填到已有组件 */
export type PickTarget =
  | { kind: 'newDom' }
  | { kind: 'dom'; id: string }
  | { kind: 'newRegion' }
  | { kind: 'canvasHost'; regionId: string }
  /** 录制：操作记成当前流程的步骤，直到点“停止录制” */
  | { kind: 'record' };

const PICK_MODE: Record<PickTarget['kind'], PickMode> = {
  newDom: 'pickDom',
  dom: 'pickDom',
  newRegion: 'drawRegion',
  canvasHost: 'pickCanvas',
  record: 'record',
};

interface Store {
  /** 正在编辑的原始配置：方案的；编辑本地包时是包展开成的配置 */
  config: AppConfig;
  /** 合成了引用的包之后的配置：列表显示与下拉选项用它（包的条目排在各列表末尾，只读） */
  view: AppConfig;
  composition: Composition;
  /** 全部包（内置与本地） */
  packs: PackInfo[];
  /** 条目来自哪个包（view 里不属于 config 的条目）；不是包的条目为 null */
  packLabel(id: string): string | null;
  /** 正在编辑的本地包；null 为编辑方案 */
  editingPack: PackInfo | null;
  /** 进入 / 退出包的编辑（先保存当前修改）；flowId 为进入后打开的包内流程（不带前缀） */
  editPack(id: string | null, flowId?: string): Promise<void>;
  /** 界面里的 id 换成执行器、标记层里的 id（编辑包时，包自己的条目在运行时带「包id:」前缀） */
  runtimeId(id: string): string;
  /** 现在看哪一页：运行 / 配置 */
  page: Page;
  setPage(page: Page): void;
  dataDir: string;
  update(mutate: (draft: AppConfig) => void): void;
  /** 立即保存（运行流程、打开浏览器前调用） */
  flush(): Promise<void>;
  /** 切换观察模式：不等防抖，立即保存生效 */
  setObserve(on: boolean): void;
  saveError: string | null;

  browser: BrowserState;
  runner: RunnerState;
  /** 运行数据（随浏览器存在，主进程推送） */
  runtimeData: DataEntryView[];
  /** 当前方案的持久数据集（主进程推送） */
  datasets: DatasetInfo[];
  /** 分析模式的状态（主进程推送） */
  research: ResearchState;
  /** 正在查看的数据集名；打开期间隐藏内嵌页面视图 */
  datasetDialog: string | null;
  setDatasetDialog(name: string | null): void;
  log(level: LogEntry['level'], message: string): void;
  statuses: ComponentStatuses;

  pick: PickTarget | null;
  startPick(target: PickTarget): Promise<void>;
  cancelPick(): Promise<void>;
  /** 开始录制到当前流程（停止用 cancelPick） */
  startRecording(): Promise<void>;
  editingRegionId: string | null;
  setEditingRegion(id: string | null): void;
  /** 新采集到的组件 id，列表据此展开 */
  focusId: string | null;

  /** 脚本编辑弹窗；打开期间隐藏内嵌页面视图 */
  scriptDialog: { selectedId?: string } | null;
  openScripts(selectedId?: string): void;
  closeScripts(): void;

  /** 方案列表与当前方案 */
  workspace: WorkspaceState;
  setWorkspace(ws: WorkspaceState): void;
  /** 先保存当前修改，再执行切换 / 新建 / 导入方案，成功后载入返回的配置；取消（null）时不变 */
  applyScheme(fn: () => Promise<LoadConfigResult | null>): Promise<void>;
  /** 打开着的看板窗口，以及看板来自哪个包 */
  dashboard: { packId: string; win: Window } | null;
  /** 打开看板窗口；已经开着就移到最前 */
  openDashboard(packId: string, title: string): void;
  schemeDialog: boolean;
  setSchemeDialog(open: boolean): void;

  /** 执行主进程调用，失败写入日志 */
  run<T>(fn: () => Promise<T>): Promise<T | undefined>;
}

const Ctx = createContext<Store | null>(null);

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error(t('StoreProvider 缺失', 'StoreProvider is missing'));
  return s;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [packs, setPacks] = useState<PackInfo[]>([]);
  const [editingPackId, setEditingPackId] = useState<string | null>(null);
  /** 编辑包期间保存的方案配置（退出时还原；入口框架从这里取） */
  const schemeRef = useRef<AppConfig | null>(null);
  const editingRef = useRef<PackInfo | null>(null);
  const [dataDir, setDataDir] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [browser, setBrowser] = useState<BrowserState>({ open: false });
  const [runner, setRunner] = useState<RunnerState>({ status: 'idle', stack: [], stepStatuses: {} });
  const [runtimeData, setRuntimeData] = useState<DataEntryView[]>([]);
  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const [research, setResearch] = useState<ResearchState>(RESEARCH_OFF);
  const [datasetDialog, setDatasetDialog] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<ComponentStatuses>({});
  const [pick, setPick] = useState<PickTarget | null>(null);
  const [editingRegionId, setEditingRegionId] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [scriptDialog, setScriptDialog] = useState<{ selectedId?: string } | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [schemeDialog, setSchemeDialog] = useState(false);
  const [dashboard, setDashboard] = useState<Store['dashboard']>(null);
  const workspaceRef = useRef<WorkspaceState | null>(null);
  workspaceRef.current = workspace;

  const configRef = useRef<AppConfig | null>(null);
  const pickRef = useRef<PickTarget | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());
  configRef.current = config;
  pickRef.current = pick;

  const log = useCallback((level: LogEntry['level'], message: string) => {
    addLogs([{ time: Date.now(), level, message }]);
  }, []);

  const save = useCallback(() => {
    saveTimer.current = null;
    const snapshot = configRef.current;
    if (!snapshot) return saving.current;
    const pack = editingRef.current;
    saving.current = saving.current.then(() =>
      (pack ? api().savePack(configToPack(snapshot, pack.pack)) : api().saveConfig(snapshot, workspaceRef.current?.activeId))
        .then(() => setSaveError(null))
        .catch((e) => setSaveError(errorText(e))),
    );
    return saving.current;
  }, []);

  const update = useCallback(
    (mutate: (draft: AppConfig) => void) => {
      const cur = configRef.current;
      if (!cur) return;
      const draft = structuredClone(cur);
      mutate(draft);
      configRef.current = draft;
      setConfig(draft);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(save, SAVE_DEBOUNCE_MS);
    },
    [save],
  );

  const flush = useCallback(async () => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      await save();
    } else {
      await saving.current;
    }
  }, [save]);

  const setObserve = useCallback(
    (on: boolean) => {
      update((d) => void (d.observeMode = on));
      void flush();
    },
    [update, flush],
  );

  /** 脚本、手机改了配置：主进程已存盘，界面里的配置跟上。编辑包时方案配置另存着一份，改那一份 */
  const applyPatch = useCallback(
    (patch: ConfigPatch) => {
      if (editingRef.current) {
        if (schemeRef.current) schemeRef.current = patched(schemeRef.current, patch);
        if (configRef.current && patch.observeMode !== undefined) setConfig((configRef.current = patched(configRef.current, { observeMode: patch.observeMode })));
        return;
      }
      update((d) => void Object.assign(d, patched(d, patch)));
      void flush();
    },
    [update, flush],
  );

  const openDashboard = useCallback(
    (packId: string, title: string) => {
      if (dashboard?.packId === packId) return dashboard.win.focus();
      dashboard?.win.close();
      const win = openDashboardWindow(title, (closed) => setDashboard((d) => (d?.win === closed ? null : d)));
      if (win) setDashboard({ packId, win });
    },
    [dashboard],
  );
  // 换方案后看板是另一个包的：关掉
  const schemeId = workspace?.activeId;
  useEffect(() => () => dashboard?.win.close(), [dashboard, schemeId]);

  const run = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (e) {
        log('error', errorText(e));
        return undefined;
      }
    },
    [log],
  );

  const applyOverlayEvent = useCallback(
    (e: OverlayEvent) => {
      const target = pickRef.current;
      if (e.type === 'recorded' && target?.kind !== 'record') return;
      if (e.type !== 'regionEdited' && e.type !== 'recorded') setPick(null);
      // 编辑包时，采集到的 iframe 路径去掉方案为这个包设的入口框架（包里存相对入口框架的路径）；
      // 入口框架不为空时不绑定网址（页面网址是平台的，包里不该写死）
      const pack = editingRef.current;
      const entry = (pack && schemeRef.current?.packs.find((p) => p.id === pack.pack.id)?.framePath) || [];
      const located = e.type === 'domPicked' || e.type === 'canvasPicked' || e.type === 'regionDrawn' || (e.type === 'recorded' && e.action !== 'key');
      if (located && entry.length) {
        const inside = entry.every((x, k) => e.framePath[k] === x);
        if (!inside) {
          log('warn', t(`采集到的元素不在这个包的入口框架（${entry.join(' → ')}）里，没有采用`, `The picked element is outside this pack's entry frame (${entry.join(' → ')}); ignored`));
          return;
        }
        e = { ...e, framePath: e.framePath.slice(entry.length), pageUrl: '' };
      }
      const path = e.type === 'pickCancelled' || !e.pageUrl ? '' : pathOf(e.pageUrl);
      switch (e.type) {
        case 'domPicked':
          if (target?.kind === 'newDom') {
            update((d) => {
              const c = newDom(d, {
                selector: e.selector,
                framePath: e.framePath,
                binding: { pattern: path, matchMode: 'exact', ignoreQuery: true, framePath: [] },
              });
              if (e.text) c.name = e.text.slice(0, 16);
              d.domComponents.push(c);
              setFocusId(c.id);
            });
            log(
              'info',
              t(
                `已采集 DOM：${e.selector}${e.framePath.length ? `（iframe：${e.framePath.join(' → ')}）` : ''}`,
                `Picked DOM: ${e.selector}${e.framePath.length ? ` (iframe: ${e.framePath.join(' → ')})` : ''}`,
              ),
            );
          } else if (target?.kind === 'dom') {
            update((d) => {
              const c = d.domComponents.find((x) => x.id === target.id);
              if (!c) return;
              c.selector = e.selector;
              c.framePath = e.framePath;
              if (!c.binding.pattern) c.binding.pattern = path;
            });
          }
          break;
        case 'canvasPicked':
          if (target?.kind === 'canvasHost') {
            update((d) => {
              const r = d.canvasRegions.find((x) => x.id === target.regionId);
              if (!r) return;
              r.canvasSelector = e.selector;
              r.framePath = e.framePath;
              r.captureSize = e.size;
              if (!r.binding.pattern) r.binding.pattern = path;
            });
          }
          break;
        case 'regionDrawn':
          if (target?.kind === 'newRegion') {
            update((d) => {
              const r = newRegion(d, {
                canvasSelector: e.selector,
                framePath: e.framePath,
                rect: e.rect,
                captureSize: e.size,
                binding: { pattern: path, matchMode: 'exact', ignoreQuery: true, framePath: [] },
              });
              d.canvasRegions.push(r);
              setFocusId(r.id);
              setEditingRegionId(r.id);
              void api().setEditingRegion(r.id);
            });
            log(
              'info',
              t(
                `已画框：${e.selector}${e.framePath.length ? `（iframe：${e.framePath.join(' → ')}）` : ''}`,
                `Region drawn: ${e.selector}${e.framePath.length ? ` (iframe: ${e.framePath.join(' → ')})` : ''}`,
              ),
            );
          }
          break;
        case 'regionEdited':
          update((d) => {
            const r = d.canvasRegions.find((x) => x.id === e.id);
            if (!r) return;
            r.rect = e.rect;
            r.captureSize = e.size;
          });
          break;
        case 'pickCancelled':
          log('info', t('已取消采集', 'Pick cancelled'));
          break;
        case 'recorded': {
          let note: ReturnType<typeof applyRecorded> | undefined;
          update((d) => void (note = applyRecorded(d, e)));
          if (note) log(note.level, note.message);
          break;
        }
      }
    },
    [update, log],
  );

  useEffect(() => {
    const s = api();
    void s.loadConfig().then((r) => {
      setConfig(r.config);
      setPacks(r.packs ?? []);
      setWorkspace(r.workspace);
      setDataDir(r.dataDir);
      if (r.issue) log('warn', r.issue);
    });
    void s.getBrowserState().then(setBrowser);
    void s.getRunnerState().then(setRunner);
    void s.getRuntimeData().then(setRuntimeData);
    void s.listDatasets().then(setDatasets);
    void s.getResearchState().then(setResearch);
    const offs = [
      s.onLogs(addLogs),
      s.onRunnerState(setRunner),
      s.onRuntimeData(setRuntimeData),
      s.onDatasets(setDatasets),
      s.onResearchState(setResearch),
      s.onPacks(setPacks),
      s.onBrowserState((b) => {
        setBrowser(b);
        if (!b.open) {
          setPick(null);
          setStatuses({});
        }
      }),
      s.onComponentStatus(setStatuses),
      s.onOverlayEvent(applyOverlayEvent),
      s.onConfigPatched(applyPatch),
    ];
    return () => offs.forEach((off) => off());
  }, [applyOverlayEvent, applyPatch, log]);

  useEffect(
    () =>
      api().onBeforeClose(() => {
        void flush().finally(() => api().closeReady());
      }),
    [flush],
  );


  const startPick = useCallback(
    async (target: PickTarget) => {
      if (!browser.open) {
        log('warn', t('请先打开浏览器', 'Open the browser first'));
        return;
      }
      await run(async () => {
        await api().setPickMode(PICK_MODE[target.kind]);
        setPick(target);
      });
    },
    [browser.open, log, run],
  );

  const startRecord = useCallback(async () => {
    if (!browser.open) {
      log('warn', t('请先打开浏览器', 'Open the browser first'));
      return;
    }
    if (!(await run(() => api().setPickMode('record').then(() => true)))) return;
    pickRef.current = { kind: 'record' };
    setPick(pickRef.current);
    update((d) => void startRecording(d, browser.url));
    log(
      'info',
      t(
        '开始录制：在页面上点击、输入、回车，会依次记成当前流程的步骤；点“停止录制”结束',
        'Recording: clicks, typing and Enter on the page are added in order as steps of the current flow; click "Stop recording" to finish',
      ),
    );
  }, [browser.open, browser.url, log, run, update]);

  // 流程开始运行时录制随之停止（主进程运行时会把页面切回空闲）
  useEffect(() => {
    if (runner.status !== 'idle' && pickRef.current?.kind === 'record') setPick(null);
  }, [runner.status]);

  const cancelPick = useCallback(async () => {
    setPick(null);
    await run(() => api().setPickMode('idle'));
  }, [run]);

  const setEditingRegion = useCallback(
    (id: string | null) => {
      setEditingRegionId(id);
      void run(() => api().setEditingRegion(id));
    },
    [run],
  );

  const openScripts = useCallback((selectedId?: string) => setScriptDialog({ selectedId }), []);
  const closeScripts = useCallback(() => setScriptDialog(null), []);

  const editPack = useCallback(
    async (id: string | null, flowId?: string) => {
      await flush();
      if (id === null) {
        const scheme = schemeRef.current;
        editingRef.current = null;
        schemeRef.current = null;
        setEditingPackId(null);
        if (scheme) {
          configRef.current = scheme;
          setConfig(scheme);
        }
      } else {
        const info = packs.find((p) => p.pack.id === id);
        if (!info) return;
        schemeRef.current ??= configRef.current;
        editingRef.current = info;
        setEditingPackId(id);
        const next = packToConfig(info.pack, flowId ? { ...schemeRef.current!, activeFlowId: flowId } : schemeRef.current!);
        configRef.current = next;
        setConfig(next);
      }
      setPick(null);
      setFocusId(null);
    },
    [flush, packs],
  );

  // 包被别处改了（复制、删除）：跟上最新版本；正在编辑的包被删除时退出编辑
  const editingPack = editingPackId ? (packs.find((p) => p.pack.id === editingPackId) ?? null) : null;
  editingRef.current = editingPack;
  useEffect(() => {
    if (editingPackId && !editingPack) void editPack(null);
  }, [editingPackId, editingPack, editPack]);

  const applyScheme = useCallback(
    async (fn: () => Promise<LoadConfigResult | null>) => {
      await editPack(null);
      await flush();
      const r = await run(fn);
      if (!r) return;
      configRef.current = r.config;
      setConfig(r.config);
      setWorkspace(r.workspace);
      setPick(null);
      setEditingRegionId(null);
      setFocusId(null);
      setStatuses({});
      setDatasetDialog(null);
      void api().listDatasets().then(setDatasets);
    },
    [flush, run, editPack],
  );

  const composition = useMemo(() => (config ? composeConfig(config, packs) : null), [config, packs]);
  const packLabel = useCallback(
    (id: string) => {
      const p = packOf(id);
      if (!p || !composition?.packs.some((u) => u.pack.id === p)) return null;
      const info = composition.packs.find((u) => u.pack.id === p)!;
      return info.pack.name || p;
    },
    [composition],
  );
  const runtimeId = useCallback((id: string) => (editingPackId && !packOf(id) ? prefixed(editingPackId, id) : id), [editingPackId]);

  const hasPanel = !!composition?.packs.some((u) => u.pack.panel);
  const { page, setPage } = usePage(workspace?.activeId, hasPanel, editingPackId);

  const value = useMemo<Store | null>(
    () =>
      config &&
      composition &&
      workspace && {
        config,
        view: composition.config,
        composition,
        packs,
        packLabel,
        editingPack,
        editPack,
        runtimeId,
        page,
        setPage,
        workspace,
        setWorkspace,
        applyScheme,
        dashboard,
        openDashboard,
        schemeDialog,
        setSchemeDialog,
        dataDir,
        update,
        flush,
        setObserve,
        saveError,
        browser,
        runner,
        log,
        statuses,
        pick,
        startPick,
        cancelPick,
        startRecording: startRecord,
        editingRegionId,
        setEditingRegion,
        focusId,
        runtimeData,
        datasets,
        research,
        datasetDialog,
        setDatasetDialog,
        scriptDialog,
        openScripts,
        closeScripts,
        run,
      },
    [config, composition, packs, packLabel, editingPack, editPack, runtimeId, page, setPage, dataDir, update, flush, setObserve, saveError, browser, runner, log, statuses, pick, startPick, cancelPick, editingRegionId, setEditingRegion, focusId, runtimeData, datasets, research, datasetDialog, scriptDialog, openScripts, closeScripts, workspace, applyScheme, dashboard, openDashboard, schemeDialog, run],
  );

  if (!value) return <div className="grid h-full place-items-center text-slate-500">{t('正在加载配置…', 'Loading configuration…')}</div>;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
