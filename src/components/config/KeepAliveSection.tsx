/** 配置页「会话保持与通知」 */
import { t } from '../../../shared/i18n';
import { KEEP_ALIVE_DATA_KEY } from '../../../shared/types';
import { useStore } from '../../store';
import { Check, Field, Input, NumberInput, Section, Select, Toggle } from '../ui';
import { useFold } from './fold';

export function KeepAliveSection() {
  const { config, view, update } = useStore();
  const k = config.keepAlive;
  const fold = useFold('keepAliveOpen', [], t('会话保持与通知', 'Keep-alive and notifications'));
  const set = (mut: (x: typeof k) => void) => update((d) => mut(d.keepAlive));
  const enable = (v: boolean) => {
    set((x) => void (x.enabled = v));
    if (v) fold.setOpen(true); // 打开后要填网址等
  };
  return (
    <Section fold={fold} title={t('会话保持与通知', 'Keep-alive and notifications')} actions={<Toggle checked={k.enabled} label={t('会话保持', 'Keep-alive')} onChange={enable} />}>
      <div className="space-y-2">
        <p className="text-[11.5px] leading-snug text-slate-500">
          {t(
            '浏览器打开期间定时访问一次，防止长时间无操作导致登录过期。结果写入运行数据 ',
            'While the browser is open, make a request periodically so the login does not expire from inactivity. The result is written to runtime data ',
          )}
          <code className="font-mono text-slate-400">{KEEP_ALIVE_DATA_KEY}</code>
          {t('（ok / status / error），可在失效规则中引用，如 ', ' (ok / status / error) and can be used in recovery rules, e.g. ')}
          <code className="font-mono text-slate-400">
            {KEEP_ALIVE_DATA_KEY}.ok {t('等于', 'equals')} false
          </code>
          {t('。', '.')}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('间隔（分钟）', 'Interval (minutes)')}>
            <NumberInput min={1} step={1} value={Math.round((k.intervalMs / 60_000) * 10) / 10} onValue={(v) => set((x) => void (x.intervalMs = Math.max(10_000, Math.round(v * 60_000))))} />
          </Field>
          <Field label={t('方式', 'Method')}>
            <Select aria-label={t('会话保持方式', 'Keep-alive method')} value={k.action} onChange={(e) => set((x) => void (x.action = e.target.value as typeof k.action))}>
              <option value="request">{t('请求网址', 'Request URL')}</option>
              <option value="script">{t('执行脚本', 'Run script')}</option>
            </Select>
          </Field>
        </div>
        {k.action === 'request' ? (
          <>
            <Field
              label={t('网址', 'URL')}
              hint={t('在当前页面中带 Cookie 请求；可写相对地址，支持 {{变量}}；非 2xx 视为失败', 'Requested from the current page with cookies; relative URLs and {{variables}} allowed; non-2xx counts as failure')}
            >
              <Input aria-label={t('会话保持网址', 'Keep-alive URL')} className="font-mono text-[12px]" value={k.url} placeholder="/api/user/info" onChange={(e) => set((x) => void (x.url = e.target.value))} />
            </Field>
            <Check checked={k.failOnRedirect} onChange={(v) => set((x) => void (x.failOnRedirect = v))} label={t('被重定向也视为失败（常见于过期跳转登录页）', 'Treat redirects as failure too (common when an expired session redirects to login)')} />
          </>
        ) : (
          <Field label={t('脚本', 'Script')} hint={t('按“立即执行”运行；抛错或 return false 视为失败', 'Runs as "Run now"; throwing or returning false counts as failure')}>
            <Select aria-label={t('会话保持脚本', 'Keep-alive script')} value={k.scriptId} onChange={(e) => set((x) => void (x.scriptId = e.target.value))}>
              <option value="">{t('（请选择脚本）', '(Select a script)')}</option>
              {view.scripts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name || t('未命名脚本', 'Untitled script')}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Check checked={config.notifications} onChange={(v) => update((d) => void (d.notifications = v))} label={t('系统通知：流程中止、检测到失效、长时间未完成', 'System notifications: flow aborted, failure detected, taking too long')} />
      </div>
    </Section>
  );
}
