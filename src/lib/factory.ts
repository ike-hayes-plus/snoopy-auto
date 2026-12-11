/**
 * 新建实体的默认值。统一经 schema 解析，保证与主进程校验一致。
 */
import {
  AccountSchema,
  CanvasRegionSchema,
  ConditionSchema,
  DomComponentSchema,
  FlowSchema,
  PopupRuleSchema,
  ProxyProfileSchema,
  RecoveryRuleSchema,
  StepSchema,
  UserScriptSchema,
  VariableSchema,
  type Account,
  type AppConfig,
  type CanvasRegion,
  type Condition,
  type DomComponent,
  type Flow,
  type PopupRule,
  type ProxyProfile,
  type RecoveryRule,
  type Step,
  type StepType,
  type UserScript,
  type Variable,
} from '../../shared/types';
import { t } from '../../shared/i18n';

export const uid = () => crypto.randomUUID().slice(0, 8);

export const REGION_COLORS = ['#22c55e', '#f97316', '#a855f7', '#3b82f6', '#ef4444', '#eab308', '#06b6d4', '#ec4899'];

export function nextName(prefix: string, existing: readonly { name: string }[]): string {
  const names = new Set(existing.map((x) => x.name));
  for (let i = existing.length + 1; ; i++) if (!names.has(`${prefix}${i}`)) return `${prefix}${i}`;
}

export function pathOf(url: string | undefined): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    return u.protocol.startsWith('http') ? u.pathname : '';
  } catch {
    return '';
  }
}

/** 新代理：期望地区留空、时区跟随出口 IP（与出口不一致是常见的风控信号） */
export const newProxy = (cfg: AppConfig, init: Partial<ProxyProfile> = {}): ProxyProfile =>
  ProxyProfileSchema.parse({ timezone: 'auto', ...init, id: uid(), name: init.name ?? nextName(t('代理', 'Proxy '), cfg.browser.network.proxies) });

export const newAccount = (cfg: AppConfig): Account => AccountSchema.parse({ id: uid(), name: nextName(t('账号', 'Account '), cfg.accounts) });

export const newVariable = (cfg: AppConfig): Variable =>
  VariableSchema.parse({ id: uid(), name: nextName(t('变量', 'var'), cfg.variables) });

export const newDom = (cfg: AppConfig, init: Partial<DomComponent> = {}): DomComponent =>
  DomComponentSchema.parse({ id: uid(), name: nextName('DOM ', cfg.domComponents), ...init });

export const newRegion = (cfg: AppConfig, init: Partial<CanvasRegion> = {}): CanvasRegion =>
  CanvasRegionSchema.parse({
    id: uid(),
    name: nextName(t('区域 ', 'Region '), cfg.canvasRegions),
    color: REGION_COLORS[cfg.canvasRegions.length % REGION_COLORS.length],
    rect: { x: 0.25, y: 0.4, w: 0.5, h: 0.15 },
    ...init,
  });

export const newCondition = (kind: Condition['kind'] = 'domVisible'): Condition =>
  ConditionSchema.parse(kind === 'urlMatch' ? { kind, binding: {} } : kind === 'domText' ? { kind, pattern: '' } : { kind });

export const newPopupRule = (cfg: AppConfig): PopupRule =>
  PopupRuleSchema.parse({
    id: uid(),
    name: nextName(t('弹窗 ', 'Popup '), cfg.popup.rules),
    detect: newCondition('domVisible'),
    close: { kind: 'click', target: { kind: 'dom' } },
  });

export function newStep(type: StepType, cfg: AppConfig): Step {
  const base = { id: uid(), type };
  switch (type) {
    case 'navigate':
      return StepSchema.parse({ ...base, url: cfg.browser.url });
    case 'click':
      return StepSchema.parse({ ...base, target: { kind: cfg.canvasRegions.length && !cfg.domComponents.length ? 'canvas' : 'dom' } });
    case 'wait':
    case 'assert':
      return StepSchema.parse({ ...base, condition: newCondition() });
    case 'pressKey':
      return StepSchema.parse({ ...base, key: 'Enter' });
    case 'injectScript':
      return StepSchema.parse({ ...base, scriptId: cfg.scripts.find((s) => s.timing === 'beforeLoad' || s.timing === 'now')?.id ?? '' });
    case 'waitData':
      return StepSchema.parse({ ...base, timeoutMs: 60_000 });
    case 'compute':
      return StepSchema.parse({ ...base, scriptId: cfg.scripts.find((s) => s.timing === 'compute')?.id ?? '', saveAs: 'decision' });
    case 'clickPlan':
      return StepSchema.parse({ ...base, observed: true });
    case 'readText':
      return StepSchema.parse({ ...base, regionId: cfg.canvasRegions[0]?.id ?? '', saveAs: 'text' });
    default:
      return StepSchema.parse(base);
  }
}

export const newScript = (cfg: AppConfig, init: Partial<UserScript> = {}): UserScript =>
  UserScriptSchema.parse({ id: uid(), name: nextName(t('脚本 ', 'Script '), cfg.scripts), ...init });

export const newRecoveryRule = (): RecoveryRule => RecoveryRuleSchema.parse({ id: uid(), condition: newCondition('domVisible') });

export const newFlow = (cfg: AppConfig): Flow => FlowSchema.parse({ id: uid(), name: nextName(t('流程 ', 'Flow '), cfg.flows) });
