/**
 * 可复用的配置编辑器：绑定网址、iframe 路径、点击目标、条件。
 */
import { Link, Pipette } from 'lucide-react';
import { useEffect, useState } from 'react';
import { dataOpLabel, DATA_OPS, type DataOp } from '../../shared/data-match';
import { conditionKindLabel, domStateLabel } from '../../shared/describe';
import { t } from '../../shared/i18n';
import { validateBinding } from '../../shared/url-matcher';
import { interpolate } from '../../shared/variables';
import type { Condition, OcrMode, Target, UrlBinding } from '../../shared/types';
import { api } from '../lib/api';
import { newCondition, pathOf } from '../lib/factory';
import { useStore } from '../store';
import { Button, Check, Field, Input, NumberInput, Select, TextArea } from './ui';

const matchModes = (): { value: UrlBinding['matchMode']; label: string }[] => [
  { value: 'exact', label: t('精确', 'Exact') },
  { value: 'prefix', label: t('前缀', 'Prefix') },
  { value: 'contains', label: t('包含', 'Contains') },
  { value: 'wildcard', label: t('通配 *', 'Wildcard *') },
  { value: 'regex', label: t('正则', 'Regex') },
];

/** 绑定网址：可手填，也可一键填入当前页或从配置网址选择 */
export function BindingEditor({ value, onChange, label = t('绑定网址', 'Bound URL') }: { value: UrlBinding; onChange(v: UrlBinding): void; label?: string }) {
  const { view: config, browser } = useStore();
  const urlVars = config.variables.filter((v) => v.kind === 'url');
  const resolved = { ...value, pattern: interpolate(value.pattern, config.variables).text };
  const error = validateBinding(resolved);
  const current = pathOf(browser.url);

  return (
    <Field
      label={label}
      error={error}
      hint={
        value.pattern
          ? t('以 / 开头只比路径，以 http(s):// 开头比完整网址；可用 {{变量}}', 'Starting with / compares the path only; starting with http(s):// compares the full URL; {{variables}} allowed')
          : t('留空表示不限页面（不建议，可能跨页面误操作）', 'Empty means any page (not recommended: actions may hit the wrong page)')
      }
    >
      <div className="flex gap-1.5">
        <Input value={value.pattern} placeholder={t('/login 或 https://…', '/login or https://…')} onChange={(e) => onChange({ ...value, pattern: e.target.value })} />
        <Button
          className="px-2"
          title={current ? t(`填入当前页路径 ${current}`, `Fill in the current page path ${current}`) : t('浏览器未打开', 'Browser not open')}
          disabled={!current}
          onClick={() => onChange({ ...value, pattern: current, matchMode: 'exact' })}
        >
          <Link size={13} />
          {t('当前页', 'Current page')}
        </Button>
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <Select
          className="w-auto flex-1"
          value=""
          disabled={!urlVars.length}
          onChange={(e) => e.target.value && onChange({ ...value, pattern: `{{${e.target.value}}}`, matchMode: 'prefix', ignoreQuery: true })}
        >
          <option value="">{urlVars.length ? t('选配置网址…', 'Pick a URL variable…') : t('无网址变量', 'No URL variables')}</option>
          {urlVars.map((v) => (
            <option key={v.id} value={v.name}>
              {v.name}：{v.value}
            </option>
          ))}
        </Select>
        <Select className="w-24" value={value.matchMode} onChange={(e) => onChange({ ...value, matchMode: e.target.value as UrlBinding['matchMode'] })}>
          {matchModes().map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </Select>
        <Check checked={value.ignoreQuery} onChange={(v) => onChange({ ...value, ignoreQuery: v })} label={t('忽略参数', 'Ignore query')} />
      </div>
    </Field>
  );
}

/** iframe 路径：每行一层，从外到内；失焦时提交（避免输入换行被立即清掉） */
export function FramePathEditor({ value, onChange }: { value: string[]; onChange(v: string[]): void }) {
  const joined = value.join('\n');
  const [text, setText] = useState(joined);
  useEffect(() => setText(joined), [joined]);
  return (
    <Field
      label={t('iframe 路径', 'iframe path')}
      hint={t('每行一层 iframe 的选择器，从外到内；留空表示在顶层页面。采集时自动填写。', 'One iframe selector per line, outermost first; empty means the top-level page. Filled in automatically when picking.')}
    >
      <TextArea
        value={text}
        placeholder={t('（顶层页面）', '(top-level page)')}
        rows={Math.max(1, value.length)}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => onChange(text.split('\n').map((s) => s.trim()).filter(Boolean))}
      />
    </Field>
  );
}

/** 选择点击目标（DOM 组件或 Canvas 区域） */
export function TargetSelect({ value, onChange }: { value: Target; onChange(v: Target): void }) {
  const { view: config } = useStore();
  const current = value.kind === 'dom' ? `dom:${value.componentId}` : `canvas:${value.regionId}`;
  return (
    <Select
      value={current === 'dom:' || current === 'canvas:' ? '' : current}
      onChange={(e) => {
        // 包里的条目 id 带「包id:」，只在第一个冒号处分开
        const at = e.target.value.indexOf(':');
        const kind = e.target.value.slice(0, at);
        const id = e.target.value.slice(at + 1);
        onChange(kind === 'canvas' ? { kind: 'canvas', regionId: id } : { kind: 'dom', componentId: id });
      }}
    >
      <option value="">{t('（请选择目标）', '(Select a target)')}</option>
      <optgroup label={t('DOM 组件', 'DOM components')}>
        {config.domComponents.map((c) => (
          <option key={c.id} value={`dom:${c.id}`}>
            {c.name || c.selector}
          </option>
        ))}
      </optgroup>
      <optgroup label={t('Canvas 区域', 'Canvas regions')}>
        {config.canvasRegions.map((r) => (
          <option key={r.id} value={`canvas:${r.id}`}>
            {r.name}
          </option>
        ))}
      </optgroup>
    </Select>
  );
}

export function DomSelect({ value, onChange, emptyLabel = t('（请选择 DOM 组件）', '(Select a DOM component)') }: { value: string; onChange(id: string): void; emptyLabel?: string }) {
  const { view: config } = useStore();
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {config.domComponents.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name || c.selector}
        </option>
      ))}
    </Select>
  );
}

export interface DataMatchValue {
  key: string;
  path: string;
  op: DataOp;
  value: string;
}

/** 运行数据比较：数据名、字段路径、比较方式、比较值 */
export function DataMatchFields<T extends DataMatchValue>({ value, onChange, keyLabel = t('数据名', 'Data name') }: { value: T; onChange(v: T): void; keyLabel?: string }) {
  const { runtimeData } = useStore();
  const listId = 'data-keys';
  return (
    <div className="space-y-1.5">
      <div className="flex gap-1.5">
        <Input
          className="font-mono"
          list={listId}
          aria-label={keyLabel}
          placeholder={t(`${keyLabel}，如 round`, `${keyLabel}, e.g. round`)}
          value={value.key}
          onChange={(e) => onChange({ ...value, key: e.target.value.replace(/[\s.{}]/g, '') })}
        />
        <datalist id={listId}>
          {runtimeData.map((d) => (
            <option key={d.key} value={d.key} />
          ))}
        </datalist>
        <Input className="font-mono" aria-label={t('字段路径', 'Field path')} placeholder={t('字段，如 status（可空）', 'Field, e.g. status (optional)')} value={value.path} onChange={(e) => onChange({ ...value, path: e.target.value.trim() })} />
      </div>
      <div className="flex gap-1.5">
        <Select className="w-28 shrink-0" aria-label={t('比较方式', 'Comparison')} value={value.op} onChange={(e) => onChange({ ...value, op: e.target.value as DataOp })}>
          {DATA_OPS.map((op) => (
            <option key={op} value={op}>
              {dataOpLabel()[op]}
            </option>
          ))}
        </Select>
        {value.op !== 'exists' && (
          <Input aria-label={t('比较值', 'Value')} placeholder={t('比较值，支持 {{变量}}', 'Value, {{variables}} allowed')} value={value.value} onChange={(e) => onChange({ ...value, value: e.target.value })} />
        )}
      </div>
    </div>
  );
}

/** 文字识别方式 */
export function OcrModeSelect({ value, onChange }: { value: OcrMode; onChange(m: OcrMode): void }) {
  return (
    <Select aria-label={t('识别方式', 'OCR mode')} className="w-24" value={value} onChange={(e) => onChange(e.target.value as OcrMode)}>
      <option value="digits">{t('数字', 'Digits')}</option>
      <option value="eng">{t('英文', 'English')}</option>
      <option value="chi_sim">{t('中文', 'Chinese')}</option>
    </Select>
  );
}

export function RegionSelect({ value, onChange }: { value: string; onChange(id: string): void }) {
  const { view: config } = useStore();
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t('（请选择 Canvas 区域）', '(Select a Canvas region)')}</option>
      {config.canvasRegions.map((r) => (
        <option key={r.id} value={r.id}>
          {r.name}
        </option>
      ))}
    </Select>
  );
}

function RegionColorFields({ value, onChange }: { value: Extract<Condition, { kind: 'regionColor' }>; onChange(v: Condition): void }) {
  const { browser, run, flush, log } = useStore();
  const sample = () =>
    run(async () => {
      await flush();
      const color = await api().sampleRegionColor(value.regionId);
      onChange({ ...value, color });
      log('info', t(`已取区域当前颜色 ${color}`, `Sampled the region's current color ${color}`));
    });
  return (
    <>
      <RegionSelect value={value.regionId} onChange={(regionId) => onChange({ ...value, regionId })} />
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          aria-label={t('目标颜色', 'Target color')}
          value={value.color || '#000000'}
          onChange={(e) => onChange({ ...value, color: e.target.value })}
          className="h-8 w-9 shrink-0 cursor-pointer rounded-md border border-line bg-field p-0.5"
        />
        <Input
          className="w-[92px] font-mono"
          value={value.color}
          placeholder="#rrggbb"
          onChange={(e) => {
            const v = e.target.value.trim();
            if (/^(#[0-9a-fA-F]{6})?$/.test(v)) onChange({ ...value, color: v });
          }}
        />
        <Button
          className="flex-1 px-2"
          disabled={!browser.open || !value.regionId}
          title={browser.open ? t('对区域截图，取占比最多的颜色', 'Screenshot the region and take its dominant color') : t('请先打开浏览器', 'Open the browser first')}
          onClick={() => void sample()}
        >
          <Pipette size={13} />
          {t('取当前颜色', 'Sample current color')}
        </Button>
      </div>
      <div className="flex items-center gap-1.5 text-[12px] text-slate-400">
        <span className="shrink-0">{t('容差', 'Tolerance')}</span>
        <NumberInput className="w-14" min={0} max={255} value={value.tolerance} onValue={(tolerance) => onChange({ ...value, tolerance: Math.round(Math.min(255, Math.max(0, tolerance))) })} />
        <span className="shrink-0">{t('占比 ≥', 'Ratio ≥')}</span>
        <NumberInput className="w-14" min={1} max={100} value={Math.round(value.minRatio * 100)} onValue={(p) => onChange({ ...value, minRatio: Math.min(100, Math.max(1, p)) / 100 })} />
        <span>%</span>
      </div>
      <p className="text-[11.5px] leading-snug text-slate-500">
        {t(
          '对区域截图，各通道差不超过容差的像素达到占比即成立。可在按钮变亮后点“取当前颜色”。',
          'Screenshots the region; met when the share of pixels within the tolerance on every channel reaches the ratio. You can click "Sample current color" once the button on the page lights up.',
        )}
      </p>
    </>
  );
}

export function ConditionEditor({ value, onChange }: { value: Condition; onChange(v: Condition): void }) {
  return (
    <div className="space-y-2 rounded-md border border-line/70 bg-black/15 p-2">
      <div className="flex items-center gap-2">
        <Select
          className="flex-1"
          value={value.kind}
          onChange={(e) => onChange({ ...newCondition(e.target.value as Condition['kind']), negate: value.negate })}
        >
          {Object.entries(conditionKindLabel()).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </Select>
        <Check checked={value.negate} onChange={(negate) => onChange({ ...value, negate })} label={t('取反', 'Negate')} />
      </div>

      {(value.kind === 'domVisible' || value.kind === 'domText' || value.kind === 'domCount' || value.kind === 'domState') && (
        <DomSelect value={value.componentId} onChange={(componentId) => onChange({ ...value, componentId })} />
      )}
      {value.kind === 'domText' && (
        <div className="flex gap-1.5">
          <Select aria-label={t('比较什么', 'Compare what')} className="w-24" value={value.read} onChange={(e) => onChange({ ...value, read: e.target.value as typeof value.read })}>
            <option value="text">{t('文字', 'Text')}</option>
            <option value="value">{t('输入的值', 'Input value')}</option>
            <option value="attr">{t('属性', 'Attribute')}</option>
          </Select>
          {value.read === 'attr' && (
            <Input aria-label={t('属性名', 'Attribute name')} className="font-mono" value={value.attr} placeholder={t('如 href、class', 'e.g. href, class')} onChange={(e) => onChange({ ...value, attr: e.target.value.trim() })} />
          )}
        </div>
      )}
      {value.kind === 'domCount' && (
        <div className="flex items-center gap-1.5 text-[12px] text-slate-400">
          <span className="shrink-0">{t('个数', 'Count')}</span>
          <Select aria-label={t('比较方式', 'Comparison')} className="w-20" value={value.op} onChange={(e) => onChange({ ...value, op: e.target.value as typeof value.op })}>
            <option value="eq">{t('等于', 'Equals')}</option>
            <option value="gte">{t('至少', 'At least')}</option>
            <option value="lte">{t('至多', 'At most')}</option>
          </Select>
          <NumberInput aria-label={t('个数', 'Count')} className="w-16" min={0} value={value.count} onValue={(count) => onChange({ ...value, count: Math.max(0, Math.round(count)) })} />
        </div>
      )}
      {value.kind === 'domCount' && <p className="text-[11.5px] leading-snug text-slate-500">{t('选择器在页面上匹配到几个元素，如列表有几项；“等于 0”表示没有。', 'How many elements the selector matches on the page, e.g. the number of list items; "Equals 0" means none.')}</p>}
      {value.kind === 'domState' && (
        <Select aria-label={t('状态', 'State')} value={value.state} onChange={(e) => onChange({ ...value, state: e.target.value as typeof value.state })}>
          {Object.entries(domStateLabel()).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </Select>
      )}
      {value.kind === 'domText' && (
        <div className="flex gap-1.5">
          <Select
            className="w-20"
            value={value.matchMode}
            onChange={(e) => onChange({ ...value, matchMode: e.target.value as typeof value.matchMode })}
          >
            <option value="equals">{t('等于', 'Equals')}</option>
            <option value="contains">{t('包含', 'Contains')}</option>
            <option value="regex">{t('正则', 'Regex')}</option>
          </Select>
          <Input value={value.pattern} placeholder={t('如 00:00 或 {{变量}}', 'e.g. 00:00 or {{variable}}')} onChange={(e) => onChange({ ...value, pattern: e.target.value })} />
        </div>
      )}
      {value.kind === 'urlMatch' && <BindingEditor label={t('网址规则', 'URL rule')} value={value.binding} onChange={(binding) => onChange({ ...value, binding })} />}
      {value.kind === 'canvasReady' && <RegionSelect value={value.regionId} onChange={(regionId) => onChange({ ...value, regionId })} />}
      {value.kind === 'regionText' && (
        <>
          <RegionSelect value={value.regionId} onChange={(regionId) => onChange({ ...value, regionId })} />
          <div className="flex gap-1.5">
            <OcrModeSelect value={value.mode} onChange={(mode) => onChange({ ...value, mode })} />
            <Select aria-label={t('比较方式', 'Comparison')} className="w-20" value={value.matchMode} onChange={(e) => onChange({ ...value, matchMode: e.target.value as typeof value.matchMode })}>
              <option value="contains">{t('包含', 'Contains')}</option>
              <option value="equals">{t('等于', 'Equals')}</option>
              <option value="regex">{t('正则', 'Regex')}</option>
            </Select>
            <Input aria-label={t('文字', 'Text')} value={value.pattern} placeholder={t('如 0 或 {{变量}}', 'e.g. 0 or {{variable}}')} onChange={(e) => onChange({ ...value, pattern: e.target.value })} />
          </div>
          <p className="text-[11.5px] leading-snug text-slate-500">
            {t(
              '对区域截图做文字识别（首次使用会下载识别模型）。区域只框住要读的文字，识别更准。',
              'Runs OCR on a screenshot of the region (the OCR model is downloaded on first use). Framing only the text to read gives better results.',
            )}
          </p>
        </>
      )}
      {value.kind === 'regionImage' && (
        <>
          <RegionSelect value={value.regionId} onChange={(regionId) => onChange({ ...value, regionId })} />
          <p className="text-[11.5px] leading-snug text-slate-500">
            {t(
              '在画面里找区域的图像模板（在配置页的 Canvas 组件里截取），找得到即成立。搜索范围和相似度在区域里设置。',
              "Looks for the region's image template on screen (captured under Canvas components on the Setup page); met when found. Search area and similarity are set on the region.",
            )}
          </p>
        </>
      )}
      {value.kind === 'regionColor' && <RegionColorFields value={value} onChange={onChange} />}
      {value.kind === 'data' && (
        <>
          <DataMatchFields value={value} onChange={(v) => onChange(v)} />
          <p className="text-[11.5px] leading-snug text-slate-500">{t('数据由脚本 auto.set 写入；不存在或已失效时不成立。', 'Data is written by scripts via auto.set; not met when missing or expired.')}</p>
        </>
      )}
      {value.kind === 'script' && (
        <>
          <TextArea
            value={value.expression}
            placeholder={t("window.game?.state === 'ready'（可用 data.xxx 读运行数据）", "window.game?.state === 'ready' (read runtime data with data.xxx)")}
            onChange={(e) => onChange({ ...value, expression: e.target.value })}
          />
          <FramePathEditor value={value.framePath} onChange={(framePath) => onChange({ ...value, framePath })} />
        </>
      )}
    </div>
  );
}
