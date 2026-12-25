/**
 * 脚本编辑弹窗：管理脚本库，编辑代码，插入模板，在当前页试运行。
 */
import { FileCode2, Play, Plus, Square, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { t } from '../../shared/i18n';
import type { UserScript } from '../../shared/types';
import { api } from '../lib/api';
import { useHidePage } from '../lib/hide-page';
import { newScript } from '../lib/factory';
import { SCRIPT_TEMPLATES, type ScriptTemplate } from '../lib/scriptTemplates';
import { useStore } from '../store';
import { Badge, Button, Check, cx, Field, IconButton, Input, Segmented, Select } from './ui';
import { PackBadge, ReadOnly } from './packs-ui';

function timingBadge(): Record<UserScript['timing'], { tone: 'blue' | 'gray' | 'green' | 'amber'; text: string }> {
  return {
    beforeLoad: { tone: 'blue', text: t('加载前', 'Before load') },
    now: { tone: 'gray', text: t('立即', 'Now') },
    library: { tone: 'green', text: t('库', 'Library') },
    compute: { tone: 'amber', text: t('计算', 'Compute') },
  };
}

const MAX_RESULT_TEXT = 50_000;
const resultText = (v: unknown) => {
  const s = JSON.stringify(v, null, 2) ?? String(v);
  return s.length > MAX_RESULT_TEXT ? t(`${s.slice(0, MAX_RESULT_TEXT)}\n…（共 ${s.length} 字符，已截断）`, `${s.slice(0, MAX_RESULT_TEXT)}\n… (${s.length} characters in total, truncated)`) : s;
};

/** 模板选择：按分组列出 */
function TemplateSelect({ placeholder, className, onPick }: { placeholder: string; className?: string; onPick(tpl: ScriptTemplate): void }) {
  const groups = [...new Set(SCRIPT_TEMPLATES.map((tpl) => tpl.group))];
  return (
    <Select className={className} aria-label={placeholder} value="" onChange={(e) => SCRIPT_TEMPLATES[Number(e.target.value)] && onPick(SCRIPT_TEMPLATES[Number(e.target.value)]!)}>
      <option value="">{placeholder}</option>
      {groups.map((g) => (
        <optgroup key={g} label={g}>
          {SCRIPT_TEMPLATES.map((tpl, i) =>
            tpl.group === g ? (
              <option key={tpl.label} value={i}>
                {tpl.label}
              </option>
            ) : null,
          )}
        </optgroup>
      ))}
    </Select>
  );
}

function CodeEditor({ value, onChange, readOnly }: { value: string; onChange(v: string): void; readOnly?: boolean }) {
  return (
    <textarea
      aria-label={t('脚本代码', 'Script code')}
      spellCheck={false}
      readOnly={readOnly}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        // Tab 插入两个空格
        if (e.key !== 'Tab' || readOnly) return;
        e.preventDefault();
        const el = e.currentTarget;
        const { selectionStart: a, selectionEnd: b } = el;
        onChange(`${value.slice(0, a)}  ${value.slice(b)}`);
        requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2));
      }}
      placeholder={t(
        '// auto.log / warn / error 写执行日志\n// await auto.set(数据名, 值, { ttl: 毫秒 }) / auto.get(数据名) / auto.del(数据名) 读写运行数据',
        '// auto.log / warn / error write to the run log\n// await auto.set(name, value, { ttl: ms }) / auto.get(name) / auto.del(name) read and write runtime data',
      )}
      className="min-h-0 w-full flex-1 resize-none rounded-md border border-line bg-[#0a0f18] p-3 font-mono text-[12.5px] leading-[1.6] text-slate-200 outline-none select-text placeholder:text-slate-600 focus:border-blue-500/70"
    />
  );
}

export function ScriptDialog() {
  useHidePage();
  const { config, view, update, flush, closeScripts, scriptDialog, browser, run, packLabel, runtimeId } = useStore();
  const [selected, setSelected] = useState<string | undefined>(scriptDialog?.selectedId ?? view.scripts[0]?.id);
  // 包里的脚本列在后面，只读（可以试运行）
  const index = config.scripts.findIndex((s) => s.id === selected);
  const script = view.scripts.find((s) => s.id === selected);
  const pack = script ? packLabel(script.id) : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeScripts();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeScripts]);

  const set = (mut: (s: UserScript) => void) => update((d) => mut(d.scripts[index]!));
  const inPage = script?.timing === 'beforeLoad' || script?.timing === 'now';
  const usedBy = (id: string) =>
    view.flows.flatMap((f) => f.steps.filter((s) => (s.type === 'injectScript' || s.type === 'compute') && s.scriptId === id).map(() => f.name));

  const add = (init: Partial<UserScript> = {}) =>
    update((d) => {
      const s = newScript(d, init);
      d.scripts.push(s);
      setSelected(s.id);
    });

  const fromTemplate = (tpl: ScriptTemplate) =>
    update((d) => {
      // 同名的库已存在：直接选中它，不重复添加
      const existing = tpl.timing === 'library' ? d.scripts.find((s) => s.timing === 'library' && s.name.trim() === tpl.name) : undefined;
      if (existing) return void setSelected(existing.id);
      const s = newScript(d, { name: tpl.name ?? tpl.label, timing: tpl.timing, code: tpl.code });
      d.scripts.push(s);
      setSelected(s.id);
    });

  const dupLibrary = script?.timing === 'library' && view.scripts.some((s) => s !== script && s.timing === 'library' && s.name.trim() === script.name.trim());

  const remove = () => {
    if (!script) return;
    const refs = usedBy(script.id);
    const name = script.name;
    const n = refs.length;
    const message = n
      ? t(`脚本「${name}」被 ${n} 个步骤引用（${[...new Set(refs)].join('、')}），仍要删除？`, `Script "${name}" is used by ${n} step${n === 1 ? '' : 's'} (${[...new Set(refs)].join(', ')}). Delete anyway?`)
      : t(`删除脚本「${name}」？`, `Delete script "${name}"?`);
    if (!confirm(message)) return;
    update((d) => void d.scripts.splice(index, 1));
    setSelected(config.scripts[index + 1]?.id ?? config.scripts[index - 1]?.id);
  };

  // 试运行：计算脚本可选超时，返回值显示在编辑器下方
  const [tryTimeout, setTryTimeout] = useState(10_000);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ id: string; text: string } | null>(null);
  const tryRun = async () => {
    if (!script) return;
    await flush();
    setRunning(true);
    setResult(null);
    try {
      const value = await run(() => api().runScript(runtimeId(script.id), script.timing === 'compute' ? tryTimeout : undefined));
      if (script.timing === 'compute' && value !== undefined) setResult({ id: script.id, text: resultText(value) });
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onMouseDown={(e) => e.target === e.currentTarget && closeScripts()}>
      <div className="flex h-full max-h-[1100px] w-full max-w-[1680px] flex-col overflow-hidden rounded-lg border border-line bg-panel shadow-2xl">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <FileCode2 size={16} className="text-blue-400" />
          <h2 className="text-[15px] font-semibold text-slate-100">{t('脚本', 'Scripts')}</h2>
          <span className="text-[12px] text-slate-500">
            {t(
              '在流程中添加“注入脚本”步骤来应用；拦截 WebSocket / fetch 请放在“打开网页”之前',
              'Apply it with an "Inject script" step in a flow; put WebSocket / fetch interception before "Open page"',
            )}
          </span>
          <IconButton className="ml-auto" title={t('关闭（Esc）', 'Close (Esc)')} onClick={closeScripts}>
            <X size={16} />
          </IconButton>
        </div>

        <div className="flex min-h-0 flex-1">
          <div className="flex w-[260px] shrink-0 flex-col border-r border-line">
            <div className="space-y-1 overflow-y-auto p-2">
              {view.scripts.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelected(s.id)}
                  className={cx('w-full rounded-md px-2.5 py-2 text-left', s.id === selected ? 'bg-blue-500/15 text-slate-100' : 'text-slate-300 hover:bg-white/5')}
                >
                  <div className="truncate text-[13px]">{s.name || t('未命名脚本', 'Unnamed script')}</div>
                  <div className="mt-0.5 flex gap-1">
                    {packLabel(s.id) && <PackBadge label={packLabel(s.id)!} />}
                    <Badge tone={timingBadge()[s.timing].tone}>{timingBadge()[s.timing].text}</Badge>
                    {((s.autoInject && s.timing === 'beforeLoad') || (s.onData.trim() && s.timing === 'compute')) && <Badge tone="green">{t('自动', 'Auto')}</Badge>}
                    {usedBy(s.id).length > 0 && (
                      <Badge>{t(`${usedBy(s.id).length} 个步骤`, `${usedBy(s.id).length} step${usedBy(s.id).length === 1 ? '' : 's'}`)}</Badge>
                    )}
                  </div>
                </button>
              ))}
              {view.scripts.length === 0 && <p className="px-2 py-3 text-[12px] text-slate-500">{t('还没有脚本，新建一个或从模板开始。', 'No scripts yet. Create one or start from a template.')}</p>}
            </div>
            <div className="mt-auto space-y-1.5 border-t border-line p-2">
              <Button className="w-full" onClick={() => add()}>
                <Plus size={14} />
                {t('新建脚本', 'New script')}
              </Button>
              <TemplateSelect placeholder={t('从模板新建…', 'New from template…')} onPick={fromTemplate} />
            </div>
          </div>

          {script ? (
            <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
              {pack && (
                <p className="flex items-center gap-1.5 rounded bg-blue-500/10 px-2 py-1 text-[12px] text-blue-300">
                  <PackBadge label={pack} />
                  {t('包里的脚本：这里只读，可以试运行；要改请去编辑包。', 'Script from a pack: read-only here, but you can test-run it. Edit the pack to change it.')}
                </p>
              )}
              <ReadOnly on={!!pack}>
              <div className="flex items-end gap-3">
                <Field label={t('名称', 'Name')} error={dupLibrary ? t('已有同名的库，请改名', 'A library with this name already exists; rename it') : null}>
                  <Input className="w-56" value={script.name} onChange={(e) => set((s) => void (s.name = e.target.value))} />
                </Field>
                <Field label={t('类型', 'Type')}>
                  <Segmented
                    value={script.timing}
                    onChange={(timing) => set((s) => void (s.timing = timing))}
                    options={[
                      { value: 'beforeLoad', label: t('页面加载前', 'Before page load') },
                      { value: 'now', label: t('立即执行一次', 'Run once now') },
                      { value: 'library', label: t('库', 'Library') },
                      { value: 'compute', label: t('计算', 'Compute') },
                    ]}
                  />
                </Field>
                {inPage && (
                <Field label={t('作用范围', 'Scope')}>
                  <Select className="w-36" value={script.scope} onChange={(e) => set((s) => void (s.scope = e.target.value as UserScript['scope']))}>
                    <option value="top">{t('仅顶层页面', 'Top page only')}</option>
                    <option value="all">{t('含所有 iframe', 'Including all iframes')}</option>
                  </Select>
                </Field>
                )}
                {script.timing === 'beforeLoad' && (
                  <div className="pb-2">
                    <Check checked={script.autoInject} onChange={(v) => set((s) => void (s.autoInject = v))} label={t('打开浏览器时自动注入', 'Inject automatically when the browser opens')} />
                  </div>
                )}
                {script.timing === 'compute' && (
                  <Field label={t('运行数据变化时自动运行', 'Run automatically when runtime data changes')}>
                    <Input className="w-64" value={script.onData} placeholder={t('如 order.id,order.status；留空不自动', 'e.g. order.id,order.status; empty: off')} onChange={(e) => set((s) => void (s.onData = e.target.value))} />
                  </Field>
                )}
              </div>
              </ReadOnly>
              <p className="text-[12px] text-slate-500">
                {script.timing === 'beforeLoad' &&
                  t(
                    '页面加载前：之后每次打开或刷新页面，都会先于页面自身代码执行（可拦截 WebSocket、fetch）；注入时当前页面也会执行一次。',
                    "Before page load: from then on, runs before the page's own code every time a page opens or reloads (can intercept WebSocket, fetch); it also runs once on the current page when injected.",
                  )}
                {script.timing === 'now' &&
                  t(
                    '立即执行一次：在当前页面执行，可使用 await，return 的值写入执行日志；出错时步骤失败。',
                    'Run once now: runs on the current page; await is allowed and the return value goes to the run log. Errors fail the step.',
                  )}
                {inPage && (
                  <>
                    {' '}
                    {t('可用 ', 'Use ')}
                    <code className="text-slate-300">auto.log / warn / error</code>
                    {t(' 写执行日志，', ' to write to the run log, ')}
                    <code className="text-slate-300">auto.set / get / del</code>
                    {t(' 读写运行数据（随浏览器存在，可设 ttl 自动失效），', ' to read and write runtime data (kept while the browser is open; set a ttl to expire it), ')}
                    <code className="text-slate-300">{t('auto.dataset(名称)', 'auto.dataset(name)')}</code>
                    {t(' 读写持久数据集；按精确颜色判断 Canvas 时用 ', ' for persistent datasets. To check exact Canvas colors, use ')}
                    <code className="text-slate-300">auto.pixels(ctx, x, y, w, h)</code>
                    {t('（页面里的 getImageData 带指纹噪声）。', ' (getImageData in the page carries fingerprint noise).')}
                  </>
                )}
                {script.timing === 'library' && (
                  <>
                    {t('库：供计算脚本用 ', 'Library: compute scripts reference it with ')}
                    <code className="text-slate-300">lib('{script.name || t('名称', 'name')}')</code>
                    {t(' 引用，名称即引用名，不能重复。用 ', '. The name is what you reference, so it must be unique. Export with ')}
                    <code className="text-slate-300">exports.x = …</code>
                    {t(' 或 ', ' or ')}
                    <code className="text-slate-300">return {'{ … }'}</code>
                    {t(' 导出；同步执行，可再引用别的库。', '. Runs synchronously and can reference other libraries.')}
                  </>
                )}
                {script.timing === 'compute' && (
                  <>
                    {t(
                      '计算：由流程中的“运行计算脚本”步骤执行，或填写数据路径后随数据变化自动运行（不需要流程在运行，按观察模式执行），在隔离的后台进程中运行（不在被测页面里，不能访问页面和网络）。可用 ',
                      'Compute: run by a "Run compute script" step in a flow, or automatically when the listed data paths change (no flow needed; runs as in observe mode), in an isolated background process (not in the page under test; no access to the page or network). Available: ',
                    )}
                    <code className="text-slate-300">data / vars / account / observing / lib / log / warn / set / dataset / highlight / observe</code>
                    {t('；返回 ', '. Return ')}
                    <code className="text-slate-300">decide({'{ plan, reason }'})</code>
                    {t(' 或 ', ' or ')}
                    <code className="text-slate-300">skip(reason)</code>
                    {t(' 交给“执行点击计划”。超时后强制结束。', ' to hand off to "Run click plan". Force-stopped on timeout.')}
                  </>
                )}
              </p>
              <CodeEditor value={script.code} readOnly={!!pack} onChange={(code) => set((s) => void (s.code = code))} />
              {result?.id === script.id && (
                <div className="relative max-h-56 shrink-0 overflow-auto rounded-md border border-line bg-[#0a0f18]">
                  <div className="sticky top-0 flex items-center bg-[#0a0f18] px-3 pt-2 text-[11px] text-slate-500">
                    {t('返回值', 'Return value')}
                    <button className="ml-auto text-slate-500 hover:text-slate-300" onClick={() => setResult(null)}>
                      {t('关闭', 'Close')}
                    </button>
                  </div>
                  <pre aria-label={t('返回值', 'Return value')} className="px-3 pb-2 font-mono text-[12px] whitespace-pre-wrap text-slate-300 select-text">
                    {result.text}
                  </pre>
                </div>
              )}
              <div className="flex items-center gap-2">
                {!pack && (
                <>
                <TemplateSelect
                  className="w-44"
                  placeholder={t('插入模板…', 'Insert template…')}
                  onPick={(tpl) => {
                    if (script.code.trim() && !confirm(t('用模板替换当前代码？', 'Replace the current code with the template?'))) return;
                    update((d) => {
                      const s = d.scripts[index]!;
                      Object.assign(s, { code: tpl.code, timing: tpl.timing }, tpl.timing === 'library' && tpl.name ? { name: tpl.name } : {});
                    });
                  }}
                />
                <Button tone="ghost" className="text-red-400 hover:text-red-300" onClick={remove}>
                  <Trash2 size={14} />
                  {t('删除脚本', 'Delete script')}
                </Button>
                </>
                )}
                {script.timing === 'compute' && (
                  <Select aria-label={t('试运行超时', 'Test run timeout')} className="ml-auto w-28" value={tryTimeout} onChange={(e) => setTryTimeout(Number(e.target.value))}>
                    {[10, 60, 300, 1800].map((s) => (
                      <option key={s} value={s * 1000}>
                        {s < 60 ? t(`限时 ${s} 秒`, `Limit ${s} s`) : t(`限时 ${s / 60} 分钟`, `Limit ${s / 60} min`)}
                      </option>
                    ))}
                  </Select>
                )}
                {running && script.timing === 'compute' ? (
                  <Button tone="danger" onClick={() => void api().stopScript()}>
                    <Square size={14} />
                    {t('停止', 'Stop')}
                  </Button>
                ) : (
                <Button
                  className={script.timing === 'compute' ? '' : 'ml-auto'}
                  tone="primary"
                  disabled={running || (inPage && !browser.open) || !script.code.trim()}
                  title={
                    inPage && !browser.open
                      ? t('请先打开浏览器', 'Open the browser first')
                      : script.timing === 'compute'
                        ? t('用当前运行数据试运行（浏览器未打开时为空）', 'Test run with the current runtime data (empty when the browser is closed)')
                        : ''
                  }
                  onClick={() => void tryRun()}
                >
                  <Play size={14} />
                  {inPage ? t('在当前页执行', 'Run on current page') : script.timing === 'library' ? t('加载检查', 'Load check') : t('试运行', 'Test run')}
                </Button>
                )}
                <Button onClick={closeScripts}>{t('完成', 'Done')}</Button>
              </div>
            </div>
          ) : (
            <div className="grid flex-1 place-items-center text-slate-500">{t('选择或新建一个脚本', 'Select or create a script')}</div>
          )}
        </div>
      </div>
    </div>
  );
}
