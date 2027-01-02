/** 在手机上改的设置：看板的 report.settings 声明哪些能改，这里排成消息和按钮，检查要改成的值。 */
import type { Dashboard } from '../../shared/dashboard';
import { t } from '../../shared/i18n';
import { bold, haltLabel, HALTS, QUOTE, type NotifySettings } from '../../shared/notify';
import type { AppConfig, Variable } from '../../shared/types';
import type { Choice } from './remote';

export type SettingGroups = NonNullable<Dashboard['report']>['settings'];

const short = (v: Variable, value: string) => (v.prefix && value.startsWith(v.prefix) ? value.slice(v.prefix.length) : value);
export const shownValue = (v: Variable, value = v.value) => short(v, value) || t('没填', 'empty');

/** 现在改得了的，按组：面板上用不上的（showWhen）、各账号分别填的不列 */
export function editable(config: AppConfig, groups: SettingGroups): { label: string; score: boolean; list: Variable[] }[] {
  const byName = (name: string) => config.variables.find((v) => v.name.trim() === name);
  const usable = (v: Variable | undefined): v is Variable =>
    !!v && !v.perAccount && !v.multiple && ['number', 'select', 'library'].includes(v.kind) && (!v.showWhen || byName(v.showWhen.name)?.value === v.showWhen.value);
  return groups.map(({ label, score, names }) => ({ label, score, list: names.map(byName).filter(usable) })).filter((g) => g.list.length);
}

export function settingLines(groups: ReturnType<typeof editable>): string[] {
  return groups.flatMap((g) => ['', bold(g.label), ...g.list.map((v) => `${QUOTE}${v.name} ${bold(shownValue(v))}`)]);
}

export function inRows(list: Choice[], size: number): Choice[][] {
  return list.flatMap((_, i) => (i % size ? [] : [list.slice(i, i + size)]));
}

export const settingChoices = (groups: ReturnType<typeof editable>): Choice[][] => inRows(groups.flatMap((g) => g.list.map((v) => ({ label: v.name, data: `edit:${v.id}` }))), 2);

/** 能直接点的值；数字的是声明的那几个（presets） */
export function optionsOf(config: AppConfig, v: Variable, presets: Record<string, number[]> = {}): string[] {
  if (v.kind === 'number') return (presets[v.name.trim()] ?? []).map(String);
  if (v.kind === 'select') return v.options ?? [];
  if (v.kind !== 'library') return [];
  return [...new Set(config.scripts.filter((s) => s.timing === 'library' && s.name.trim().startsWith(v.prefix ?? '')).map((s) => s.name.trim()))];
}

/** 数字一行放三个，最后另有「自己填」 */
export function optionChoices(v: Variable, options: string[]): Choice[][] {
  const number = v.kind === 'number';
  const list = options.map((o, i) => ({ label: `${o === v.value ? '✓ ' : ''}${number ? Number(o).toLocaleString('en-US') : short(v, o)}`, data: `pick:${v.id}:${i}` }));
  return [...inRows(list, number ? 3 : 2), ...(number ? [[{ label: t('自己填', 'Other number'), data: `fill:${v.id}` }]] : [])];
}

/** 数字能不能改成这个；不行的抛出原因 */
export function checkNumber(v: Variable, value: number): void {
  if (!(value > 0)) throw new Error(t('要大于 0：填 0 有特别的意思（如不设上限），只能在应用里改', 'Must be above 0: 0 has a special meaning (such as no limit) and can only be set in the app'));
  if (v.min !== undefined && value < v.min) throw new Error(t(`不能小于 ${v.min}`, `Must be at least ${v.min}`));
  if (v.max !== undefined && value > v.max) throw new Error(t(`不能大于 ${v.max}`, `Must be at most ${v.max}`));
}

/** 改大很多时提醒一句，免得多打一个 0 */
export function jump(v: Variable, value: number): string[] {
  const times = value / Number(v.value);
  return Number.isFinite(times) && times >= 2 ? [t(`是现在的 ${Math.round(times * 10) / 10} 倍，看清楚再点`, `That is ${Math.round(times * 10) / 10} times the current value; check before confirming`)] : [];
}

const EVERY = [15, 30, 60, 120];

/** 开关通知的按钮：停止投注的几种、定时成绩和隔多久 */
export function noticeChoices(s: NotifySettings): Choice[][] {
  const mark = (on: boolean) => (on ? '✓ ' : '✕ ');
  return [
    ...inRows(HALTS.map((k) => ({ label: mark(s.halts[k]) + haltLabel(k), data: `notices:${k}` })), 2),
    [{ label: mark(s.report) + t('定时成绩', 'Scheduled results'), data: 'notices:report' }],
    ...(s.report ? [EVERY.map((m) => ({ label: `${m === s.everyMinutes ? '✓ ' : ''}${t(`${m} 分钟`, `${m} min`)}`, data: `notices:${m}` }))] : []),
  ];
}

/** 点了其中一个以后的设置；认不出来的原样 */
export function toggled(s: NotifySettings, change: string): NotifySettings {
  const halt = HALTS.find((k) => k === change);
  if (halt) return { ...s, halts: { ...s.halts, [halt]: !s.halts[halt] } };
  if (change === 'report') return { ...s, report: !s.report };
  const every = EVERY.find((m) => String(m) === change);
  return every ? { ...s, everyMinutes: every } : s;
}
