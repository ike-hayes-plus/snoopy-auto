/**
 * 界面状态：配置（界面为准，自动保存到主进程）、浏览器/执行器状态、日志、组件就绪状态、采集流程。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { BrowserState, DataEntryView, DatasetInfo, LoadConfigResult, LogEntry, RunnerState, WorkspaceState } from '../shared/ipc';
import type { ComponentStatuses, OverlayEvent, PickMode } from '../shared/overlay';
import type { AppConfig } from '../shared/types';
import { api, errorText } from './lib/api';
import { newDom, newRegion, pathOf } from './lib/factory';

const SAVE_DEBOUNCE_MS = 300;

/** 界面中的日志条目：id 作为列表 key，保留旧条目时不必重渲染 */
export type UiLog = LogEntry & { id: number };
let logSeq = 0;
const appendLogs = (list: UiLog[], entries: LogEntry[]): UiLog[] => {
  const next = list.concat(entries.map((e) => ({ ...e, id: ++logSeq })));
  return next.length > MAX_LOGS ? next.slice(-MAX_LOGS) : next;
};
const MAX_LOGS = 1000;

/** 当前采集的用途：新建，或回填到已有组件 */
export type PickTarget =
  | { kind: 'newDom' }
  | { kind: 'dom'; id: string }
  | { kind: 'newRegion' }
  | { kind: 'canvasHost'; regionId: string };

const PICK_MODE: Record<PickTarget['kind'], PickMode> = {
  newDom: 'pickDom',
  dom: 'pickDom',
  newRegion: 'drawRegion',
  canvasHost: 'pickCanvas',
};

interface Store {
  config: AppConfig;
  dataDir: string;
  update(mutate: (draft: AppConfig) => void): void;
  /** 立即保存（运行流程、打开浏览器前调用） */
  flush(): Promise<void>;
  saveError: string | null;

  browser: BrowserState;
  runner: RunnerState;
  logs: UiLog[];
  clearLogs(): void;
  /** 运行数据（随浏览器存在，主进程推送） */
  runtimeData: DataEntryView[];
  /** 当前方案的持久数据集（主进程推送） */
  datasets: DatasetInfo[];
  /** 正在查看的数据集名；打开期间隐藏内嵌页面视图 */
  datasetDialog: string | null;
  setDatasetDialog(name: string | null): void;
  log(level: LogEntry['level'], message: string): void;
  statuses: ComponentStatuses;

  pick: PickTarget | null;
  startPick(target: PickTarget): Promise<void>;
  cancelPick(): Promise<void>;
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
  /** 先保存当前修改，再执行切换 / 新建方案，成功后载入新方案配置 */
  applyScheme(fn: () => Promise<LoadConfigResult>): Promise<void>;
  schemeDialog: boolean;
  setSchemeDialog(open: boolean): void;

  /** 执行主进程调用，失败写入日志 */
  run<T>(fn: () => Promise<T>): Promise<T | undefined>;
}

const Ctx = createContext<Store | null>(null);

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('StoreProvider 缺失');
  return s;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [dataDir, setDataDir] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [browser, setBrowser] = useState<BrowserState>({ open: false });
  const [runner, setRunner] = useState<RunnerState>({ status: 'idle', iteration: 0, totalIterations: null, stepStatuses: {} });
  const [logs, setLogs] = useState<UiLog[]>([]);
  const [runtimeData, setRuntimeData] = useState<DataEntryView[]>([]);
  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const [datasetDialog, setDatasetDialog] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<ComponentStatuses>({});
  const [pick, setPick] = useState<PickTarget | null>(null);
  const [editingRegionId, setEditingRegionId] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [scriptDialog, setScriptDialog] = useState<{ selectedId?: string } | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [schemeDialog, setSchemeDialog] = useState(false);
  const workspaceRef = useRef<WorkspaceState | null>(null);
  workspaceRef.current = workspace;

  const configRef = useRef<AppConfig | null>(null);
  const pickRef = useRef<PickTarget | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());
  configRef.current = config;
  pickRef.current = pick;

  const log = useCallback((level: LogEntry['level'], message: string) => {
    setLogs((l) => appendLogs(l, [{ time: Date.now(), level, message }]));
  }, []);

  const save = useCallback(() => {
    saveTimer.current = null;
    const snapshot = configRef.current;
    if (!snapshot) return saving.current;
    saving.current = saving.current.then(() =>
      api()
        .saveConfig(snapshot, workspaceRef.current?.activeId)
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
      if (e.type !== 'regionEdited') setPick(null);
      const path = pathOf(e.pageUrl);
      switch (e.type) {
        case 'domPicked':
          if (target?.kind === 'newDom') {
            update((d) => {
              const c = newDom(d, {
                selector: e.selector,
                framePath: e.framePath,
                binding: { pattern: path, matchMode: 'exact', ignoreQuery: true },
              });
              if (e.text) c.name = e.text.slice(0, 16);
              d.domComponents.push(c);
              setFocusId(c.id);
            });
            log('info', `已采集 DOM：${e.selector}${e.framePath.length ? `（iframe：${e.framePath.join(' → ')}）` : ''}`);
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
                binding: { pattern: path, matchMode: 'exact', ignoreQuery: true },
              });
              d.canvasRegions.push(r);
              setFocusId(r.id);
              setEditingRegionId(r.id);
              void api().setEditingRegion(r.id);
            });
            log('info', `已画框：${e.selector}${e.framePath.length ? `（iframe：${e.framePath.join(' → ')}）` : ''}`);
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
          log('info', '已取消采集');
          break;
      }
    },
    [update, log],
  );

  useEffect(() => {
    const s = api();
    void s.loadConfig().then((r) => {
      setConfig(r.config);
      setWorkspace(r.workspace);
      setDataDir(r.dataDir);
      if (r.issue) log('warn', r.issue);
    });
    void s.getBrowserState().then(setBrowser);
    void s.getRunnerState().then(setRunner);
    void s.getRuntimeData().then(setRuntimeData);
    void s.listDatasets().then(setDatasets);
    const offs = [
      s.onLogs((entries) => setLogs((l) => appendLogs(l, entries))),
      s.onRunnerState(setRunner),
      s.onRuntimeData(setRuntimeData),
      s.onDatasets(setDatasets),
      s.onBrowserState((b) => {
        setBrowser(b);
        if (!b.open) {
          setPick(null);
          setStatuses({});
        }
      }),
      s.onComponentStatus(setStatuses),
      s.onOverlayEvent(applyOverlayEvent),
    ];
    return () => offs.forEach((off) => off());
  }, [applyOverlayEvent, log]);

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
        log('warn', '请先打开浏览器');
        return;
      }
      await run(async () => {
        await api().setPickMode(PICK_MODE[target.kind]);
        setPick(target);
      });
    },
    [browser.open, log, run],
  );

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

  // 界面弹窗打开期间隐藏内嵌页面视图（原生视图总在界面之上，会挡住弹窗）
  const anyDialog = !!scriptDialog || schemeDialog || datasetDialog !== null;
  useEffect(() => api().setViewHidden(anyDialog), [anyDialog]);

  const applyScheme = useCallback(
    async (fn: () => Promise<LoadConfigResult>) => {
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
    [flush, run],
  );

  const value = useMemo<Store | null>(
    () =>
      config &&
      workspace && {
        config,
        workspace,
        setWorkspace,
        applyScheme,
        schemeDialog,
        setSchemeDialog,
        dataDir,
        update,
        flush,
        saveError,
        browser,
        runner,
        logs,
        clearLogs: () => setLogs([]),
        log,
        statuses,
        pick,
        startPick,
        cancelPick,
        editingRegionId,
        setEditingRegion,
        focusId,
        runtimeData,
        datasets,
        datasetDialog,
        setDatasetDialog,
        scriptDialog,
        openScripts,
        closeScripts,
        run,
      },
    [config, dataDir, update, flush, saveError, browser, runner, logs, log, statuses, pick, startPick, cancelPick, editingRegionId, setEditingRegion, focusId, runtimeData, datasets, datasetDialog, scriptDialog, openScripts, closeScripts, workspace, applyScheme, schemeDialog, run],
  );

  if (!value) return <div className="grid h-full place-items-center text-slate-500">正在加载配置…</div>;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
