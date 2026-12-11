/**
 * 可复用的配置编辑器：绑定网址、iframe 路径、点击目标、条件。
 */
import { Link, Pipette } from 'lucide-react';
import { useEffect, useState } from 'react';
import { DATA_OP_LABEL, DATA_OPS, type DataOp } from '../../shared/data-match';
import { CONDITION_KIND_LABEL, DOM_STATE_LABEL } from '../../shared/describe';
import { validateBinding } from '../../shared/url-matcher';
import { interpolate } from '../../shared/variables';
import type { Condition, OcrMode, Target, UrlBinding } from '../../shared/types';
import { api } from '../lib/api';
import { newCondition, pathOf } from '../lib/factory';
import { useStore } from '../store';
import { Button, Check, Field, Input, NumberInput, Select, TextArea } from './ui';

const MATCH_MODES: { value: UrlBinding['matchMode']; label: string }[] = [
  { value: 'exact', label: '精确' },
  { value: 'prefix', label: '前缀' },
  { value: 'contains', label: '包含' },
  { value: 'wildcard', label: '通配 *' },
  { value: 'regex', label: '正则' },
];

/** 绑定网址：可手填，也可一键填入当前页或从配置网址选择 */
export function BindingEditor({ value, onChange, label = '绑定网址' }: { value: UrlBinding; onChange(v: UrlBinding): void; label?: string }) {
  const { view: config, browser } = useStore();
  const urlVars = config.variables.filter((v) => v.kind === 'url');
  const resolved = { ...value, pattern: interpolate(value.pattern, config.variables).text };
  const error = validateBinding(resolved);
  const current = pathOf(browser.url);

  return (
    <Field
      label={label}
      error={error}
      hint={value.pattern ? '以 / 开头只比路径，以 http(s):// 开头比完整网址；可用 {{变量}}' : '留空表示不限页面（不建议，可能跨页面误操作）'}
    >
      <div className="flex gap-1.5">
        <Input value={value.pattern} placeholder="/login 或 https://…" onChange={(e) => onChange({ ...value, pattern: e.target.value })} />
        <Button
          className="px-2"
          title={current ? `填入当前页路径 ${current}` : '浏览器未打开'}
          disabled={!current}
          onClick={() => onChange({ ...value, pattern: current, matchMode: 'exact' })}
        >
          <Link size={13} />
          当前页
        </Button>
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        <Select
          className="w-auto flex-1"
          value=""
          disabled={!urlVars.length}
          onChange={(e) => e.target.value && onChange({ ...value, pattern: `{{${e.target.value}}}`, matchMode: 'prefix', ignoreQuery: true })}
        >
          <option value="">{urlVars.length ? '选配置网址…' : '无网址变量'}</option>
          {urlVars.map((v) => (
            <option key={v.id} value={v.name}>
              {v.name}：{v.value}
            </option>
          ))}
        </Select>
        <Select className="w-24" value={value.matchMode} onChange={(e) => onChange({ ...value, matchMode: e.target.value as UrlBinding['matchMode'] })}>
          {MATCH_MODES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </Select>
        <Check checked={value.ignoreQuery} onChange={(v) => onChange({ ...value, ignoreQuery: v })} label="忽略参数" />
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
    <Field label="iframe 路径" hint="每行一层 iframe 的选择器，从外到内；留空表示在顶层页面。采集时自动填写。">
      <TextArea
        value={text}
        placeholder="（顶层页面）"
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
      <option value="">（请选择目标）</option>
      <optgroup label="DOM 组件">
        {config.domComponents.map((c) => (
          <option key={c.id} value={`dom:${c.id}`}>
            {c.name || c.selector}
          </option>
        ))}
      </optgroup>
      <optgroup label="Canvas 区域">
        {config.canvasRegions.map((r) => (
          <option key={r.id} value={`canvas:${r.id}`}>
            {r.name}
          </option>
        ))}
      </optgroup>
    </Select>
  );
}

export function DomSelect({ value, onChange, emptyLabel = '（请选择 DOM 组件）' }: { value: string; onChange(id: string): void; emptyLabel?: string }) {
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
export function DataMatchFields<T extends DataMatchValue>({ value, onChange, keyLabel = '数据名' }: { value: T; onChange(v: T): void; keyLabel?: string }) {
  const { runtimeData } = useStore();
  const listId = 'snoopy-data-keys';
  return (
    <div className="space-y-1.5">
      <div className="flex gap-1.5">
        <Input
          className="font-mono"
          list={listId}
          aria-label={keyLabel}
          placeholder={`${keyLabel}，如 round`}
          value={value.key}
          onChange={(e) => onChange({ ...value, key: e.target.value.replace(/[\s.{}]/g, '') })}
        />
        <datalist id={listId}>
          {runtimeData.map((d) => (
            <option key={d.key} value={d.key} />
          ))}
        </datalist>
        <Input className="font-mono" aria-label="字段路径" placeholder="字段，如 status（可空）" value={value.path} onChange={(e) => onChange({ ...value, path: e.target.value.trim() })} />
      </div>
      <div className="flex gap-1.5">
        <Select className="w-28 shrink-0" aria-label="比较方式" value={value.op} onChange={(e) => onChange({ ...value, op: e.target.value as DataOp })}>
          {DATA_OPS.map((op) => (
            <option key={op} value={op}>
              {DATA_OP_LABEL[op]}
            </option>
          ))}
        </Select>
        {value.op !== 'exists' && (
          <Input aria-label="比较值" placeholder="比较值，支持 {{变量}}" value={value.value} onChange={(e) => onChange({ ...value, value: e.target.value })} />
        )}
      </div>
    </div>
  );
}

/** 文字识别方式 */
export function OcrModeSelect({ value, onChange }: { value: OcrMode; onChange(m: OcrMode): void }) {
  return (
    <Select aria-label="识别方式" className="w-24" value={value} onChange={(e) => onChange(e.target.value as OcrMode)}>
      <option value="digits">数字</option>
      <option value="eng">英文</option>
      <option value="chi_sim">中文</option>
    </Select>
  );
}

export function RegionSelect({ value, onChange }: { value: string; onChange(id: string): void }) {
  const { view: config } = useStore();
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">（请选择 Canvas 区域）</option>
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
      log('info', `已取区域当前颜色 ${color}`);
    });
  return (
    <>
      <RegionSelect value={value.regionId} onChange={(regionId) => onChange({ ...value, regionId })} />
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          aria-label="目标颜色"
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
          title={browser.open ? '对区域截图，取占比最多的颜色' : '请先打开浏览器'}
          onClick={() => void sample()}
        >
          <Pipette size={13} />
          取当前颜色
        </Button>
      </div>
      <div className="flex items-center gap-1.5 text-[12px] text-slate-400">
        <span className="shrink-0">容差</span>
        <NumberInput className="w-14" min={0} max={255} value={value.tolerance} onValue={(tolerance) => onChange({ ...value, tolerance: Math.round(Math.min(255, Math.max(0, tolerance))) })} />
        <span className="shrink-0">占比 ≥</span>
        <NumberInput className="w-14" min={1} max={100} value={Math.round(value.minRatio * 100)} onValue={(p) => onChange({ ...value, minRatio: Math.min(100, Math.max(1, p)) / 100 })} />
        <span>%</span>
      </div>
      <p className="text-[11.5px] leading-snug text-slate-500">对区域截图，各通道差不超过容差的像素达到占比即成立。可在按钮变亮后点“取当前颜色”。</p>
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
          {Object.entries(CONDITION_KIND_LABEL).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </Select>
        <Check checked={value.negate} onChange={(negate) => onChange({ ...value, negate })} label="取反" />
      </div>

      {(value.kind === 'domVisible' || value.kind === 'domText' || value.kind === 'domCount' || value.kind === 'domState') && (
        <DomSelect value={value.componentId} onChange={(componentId) => onChange({ ...value, componentId })} />
      )}
      {value.kind === 'domText' && (
        <div className="flex gap-1.5">
          <Select aria-label="比较什么" className="w-24" value={value.read} onChange={(e) => onChange({ ...value, read: e.target.value as typeof value.read })}>
            <option value="text">文字</option>
            <option value="value">输入的值</option>
            <option value="attr">属性</option>
          </Select>
          {value.read === 'attr' && (
            <Input aria-label="属性名" className="font-mono" value={value.attr} placeholder="如 href、class" onChange={(e) => onChange({ ...value, attr: e.target.value.trim() })} />
          )}
        </div>
      )}
      {value.kind === 'domCount' && (
        <div className="flex items-center gap-1.5 text-[12px] text-slate-400">
          <span className="shrink-0">个数</span>
          <Select aria-label="比较方式" className="w-20" value={value.op} onChange={(e) => onChange({ ...value, op: e.target.value as typeof value.op })}>
            <option value="eq">等于</option>
            <option value="gte">至少</option>
            <option value="lte">至多</option>
          </Select>
          <NumberInput aria-label="个数" className="w-16" min={0} value={value.count} onValue={(count) => onChange({ ...value, count: Math.max(0, Math.round(count)) })} />
        </div>
      )}
      {value.kind === 'domCount' && <p className="text-[11.5px] leading-snug text-slate-500">选择器在页面上匹配到几个元素，如列表有几项；“等于 0”表示没有。</p>}
      {value.kind === 'domState' && (
        <Select aria-label="状态" value={value.state} onChange={(e) => onChange({ ...value, state: e.target.value as typeof value.state })}>
          {Object.entries(DOM_STATE_LABEL).map(([k, label]) => (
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
            <option value="equals">等于</option>
            <option value="contains">包含</option>
            <option value="regex">正则</option>
          </Select>
          <Input value={value.pattern} placeholder="如 00:00 或 {{变量}}" onChange={(e) => onChange({ ...value, pattern: e.target.value })} />
        </div>
      )}
      {value.kind === 'urlMatch' && <BindingEditor label="网址规则" value={value.binding} onChange={(binding) => onChange({ ...value, binding })} />}
      {value.kind === 'canvasReady' && <RegionSelect value={value.regionId} onChange={(regionId) => onChange({ ...value, regionId })} />}
      {value.kind === 'regionText' && (
        <>
          <RegionSelect value={value.regionId} onChange={(regionId) => onChange({ ...value, regionId })} />
          <div className="flex gap-1.5">
            <OcrModeSelect value={value.mode} onChange={(mode) => onChange({ ...value, mode })} />
            <Select aria-label="比较方式" className="w-20" value={value.matchMode} onChange={(e) => onChange({ ...value, matchMode: e.target.value as typeof value.matchMode })}>
              <option value="contains">包含</option>
              <option value="equals">等于</option>
              <option value="regex">正则</option>
            </Select>
            <Input aria-label="文字" value={value.pattern} placeholder="如 0 或 {{变量}}" onChange={(e) => onChange({ ...value, pattern: e.target.value })} />
          </div>
          <p className="text-[11.5px] leading-snug text-slate-500">对区域截图做文字识别（首次使用会下载识别模型）。区域只框住要读的文字，识别更准。</p>
        </>
      )}
      {value.kind === 'regionImage' && (
        <>
          <RegionSelect value={value.regionId} onChange={(regionId) => onChange({ ...value, regionId })} />
          <p className="text-[11.5px] leading-snug text-slate-500">在画面里找区域的图像模板（在左栏 Canvas 组件里截取），找得到即成立。搜索范围和相似度在区域里设置。</p>
        </>
      )}
      {value.kind === 'regionColor' && <RegionColorFields value={value} onChange={onChange} />}
      {value.kind === 'data' && (
        <>
          <DataMatchFields value={value} onChange={(v) => onChange(v)} />
          <p className="text-[11.5px] leading-snug text-slate-500">数据由脚本 snoopy.set 写入；不存在或已失效时不成立。</p>
        </>
      )}
      {value.kind === 'script' && (
        <>
          <TextArea
            value={value.expression}
            placeholder="window.game?.state === 'ready'（可用 data.xxx 读运行数据）"
            onChange={(e) => onChange({ ...value, expression: e.target.value })}
          />
          <FramePathEditor value={value.framePath} onChange={(framePath) => onChange({ ...value, framePath })} />
        </>
      )}
    </div>
  );
}
