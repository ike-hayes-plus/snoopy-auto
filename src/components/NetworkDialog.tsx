/**
 * 网络设置：左边列出“直连”和存下的代理，点哪个就用哪个，右边显示它的设置（直连没有可设置的项，显示为空且不可编辑）。
 * 选择在下次打开浏览器时生效（顶栏的切换在空闲时自动重开浏览器，这里有“重新打开浏览器”按钮）。
 * 代理的账号密码等都直接存在代理里。
 */
import { Copy, Eye, EyeOff, Globe, Plus, RotateCw, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { t } from '../../shared/i18n';
import { proxyLabel, proxyProblem, resolveNetwork } from '../../shared/network';
import type { ProxyProfile } from '../../shared/types';
import { api } from '../lib/api';
import { useHidePage } from '../lib/hide-page';
import { newProxy } from '../lib/factory';
import { useStore } from '../store';
import { Button, cx, Field, IconButton, Input, Select } from './ui';

const TZ_FOLLOW = { system: '', exit: 'auto' } as const;
const EMPTY: ProxyProfile = { id: '', name: '', proxy: '', username: '', password: '', bypass: '', expectCountry: '', timezone: '', language: '' };

export function NetworkDialog({ onClose }: { onClose(): void }) {
  useHidePage();
  const { config, update, flush, browser, runner, run } = useStore();
  const [showPass, setShowPass] = useState(false);
  const net = config.browser.network;
  const idle = runner.status === 'idle';
  const selected = net.proxies.find((p) => p.id === net.activeProxyId) ?? null;
  const missing = !!net.activeProxyId && !selected;

  const problemOf = (p: ProxyProfile) => proxyProblem(p, net.ipCheckUrl);
  const active = useMemo(() => {
    try {
      return { error: null, plan: resolveNetwork(net) };
    } catch (e) {
      return { error: (e as Error).message, plan: null };
    }
  }, [net]);

  const choose = (id: string) => update((d) => void (d.browser.network.activeProxyId = id));
  const set = (patch: Partial<ProxyProfile>) => {
    if (selected) update((d) => void Object.assign(d.browser.network.proxies.find((p) => p.id === selected.id)!, patch));
  };
  const add = (init: Partial<ProxyProfile> = {}) => {
    const p = newProxy(config, init);
    update((d) => {
      d.browser.network.proxies.push(p);
      d.browser.network.activeProxyId = p.id;
    });
  };
  const remove = (p: ProxyProfile) => {
    const name = proxyLabel(p);
    if (!confirm(t(`删除代理「${name}」？删除后改为直连。`, `Delete proxy "${name}"? The connection switches to direct.`))) return;
    update((d) => {
      d.browser.network.proxies = d.browser.network.proxies.filter((x) => x.id !== p.id);
      d.browser.network.activeProxyId = '';
    });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const exit = browser.network?.exit;
  const item = (id: string, title: string, sub: string, error: string | null) => (
    <button
      key={id || 'direct'}
      type="button"
      role="radio"
      aria-checked={net.activeProxyId === id}
      className={cx(
        'flex w-full flex-col items-start rounded-md border px-2.5 py-1.5 text-left',
        net.activeProxyId === id ? 'border-blue-500/70 bg-blue-500/15' : 'border-transparent hover:bg-white/5',
      )}
      onClick={() => choose(id)}
    >
      <span className="w-full truncate text-[13px] text-slate-200">{title}</span>
      <span className={cx('w-full truncate text-[11.5px]', error ? 'text-red-400' : 'text-slate-500')}>{error ?? sub}</span>
    </button>
  );

  // 直连显示为空且不可编辑
  const f = selected ?? EMPTY;
  const off = !selected;
  const tzMode = f.timezone === TZ_FOLLOW.system ? 'system' : f.timezone.toLowerCase() === TZ_FOLLOW.exit ? 'exit' : 'custom';
  const current = browser.network?.proxy ? t(`代理「${browser.network.name ?? ''}」`, `proxy "${browser.network.name ?? ''}"`) : t('直连', 'direct');
  const exitWhere = exit ? `${exit.country || t('未知地区', 'unknown region')}${exit.timezone ? t(`，${exit.timezone}`, `, ${exit.timezone}`) : ''}` : '';
  const proxyServer = active.plan?.proxy?.server;
  const footer = proxyServer
    ? active.plan?.checkUrl
      ? t(`将经 ${proxyServer} 访问，打开时检查出口`, `Will connect via ${proxyServer}, checking the exit IP on open`)
      : t(`将经 ${proxyServer} 访问`, `Will connect via ${proxyServer}`)
    : t('直连', 'Direct');
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-8 whitespace-normal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label={t('网络', 'Network')} className="flex max-h-[760px] w-full max-w-[780px] flex-col overflow-hidden rounded-lg border border-line bg-panel shadow-2xl">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <Globe size={16} className="shrink-0 text-blue-400" />
          <h2 className="shrink-0 text-[15px] font-semibold text-slate-100">{t('网络', 'Network')}</h2>
          {browser.open && (
            <span className="ml-3 min-w-0 truncate text-[12px] text-slate-400">
              {t(`当前浏览器：${current}`, `Current browser: ${current}`)}
              {exit && t(`，出口 ${exit.ip}（${exitWhere}）`, `, exit IP ${exit.ip} (${exitWhere})`)}
            </span>
          )}
          <IconButton className="ml-auto" title={t('关闭（Esc）', 'Close (Esc)')} onClick={onClose}>
            <X size={16} />
          </IconButton>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* 左：选择 */}
          <div className="flex w-[230px] shrink-0 flex-col border-r border-line">
            <div role="radiogroup" aria-label={t('代理或直连', 'Proxy or direct')} className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
              {item('', t('直连', 'Direct'), t('不走代理', 'No proxy'), null)}
              {net.proxies.map((p) => item(p.id, proxyLabel(p), p.proxy.trim() || t('没有填代理地址', 'No proxy address'), problemOf(p)))}
              {missing && <p className="px-2.5 py-1 text-[11.5px] text-red-400">{t('选中的代理已被删除，请重新选择', 'The selected proxy was deleted; choose again')}</p>}
            </div>
            <div className="flex gap-1.5 border-t border-line p-2">
              <Button className="h-7 flex-1 px-2" onClick={() => add()}>
                <Plus size={14} />
                {t('新建', 'New')}
              </Button>
              <Button
                className="h-7 px-2"
                disabled={!selected}
                title={t('复制当前代理（如换一个 sid 得到另一条线路）', 'Duplicate the current proxy (e.g. change the sid to get another route)')}
                onClick={() => selected && add({ ...selected, name: t(`${proxyLabel(selected)} 副本`, `${proxyLabel(selected)} copy`) })}
              >
                <Copy size={14} />
                {t('复制', 'Duplicate')}
              </Button>
              <IconButton className="text-red-400" title={t('删除当前代理', 'Delete the current proxy')} disabled={!selected} onClick={() => selected && remove(selected)}>
                <Trash2 size={14} />
              </IconButton>
            </div>
          </div>

          {/* 右：所选的设置 */}
          <div className="min-w-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
            <p className="text-[12px] leading-relaxed text-slate-500">
              {off
                ? t('直连：不走代理，不检查出口，时区与语言跟随系统，没有可设置的项。', 'Direct: no proxy, no exit check, time zone and language follow the system. Nothing to set.')
                : t('代理连不上时页面打不开，不会改用直连；开代理时 WebRTC 只走代理。', "If the proxy can't connect, pages won't load (no fallback to direct). With a proxy on, WebRTC goes through the proxy only.")}
            </p>
            <fieldset disabled={off} className={cx('space-y-3', off && 'opacity-50')}>
              <Field label={t('名称', 'Name')}>
                <Input value={f.name} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label={t('代理地址', 'Proxy address')} hint={t('http://主机:端口 或 socks5://主机:端口', 'http://host:port or socks5://host:port')}>
                <Input
                  className="font-mono text-[12px]"
                  value={f.proxy}
                  placeholder={off ? '' : t('http://主机:端口', 'http://host:port')}
                  onChange={(e) => set({ proxy: e.target.value })}
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('账号', 'Username')} hint={t('SOCKS 代理不支持账号密码', "SOCKS proxies don't support username and password")}>
                  <Input value={f.username} onChange={(e) => set({ username: e.target.value })} />
                </Field>
                <Field label={t('密码', 'Password')} hint={t('导出方案时可选择不含密码', 'You can leave passwords out when exporting the scheme')}>
                  <div className="flex gap-1">
                    <Input type={showPass ? 'text' : 'password'} value={f.password} onChange={(e) => set({ password: e.target.value })} />
                    <IconButton title={showPass ? t('隐藏密码', 'Hide password') : t('显示密码', 'Show password')} onClick={() => setShowPass((v) => !v)}>
                      {showPass ? <EyeOff size={14} /> : <Eye size={14} />}
                    </IconButton>
                  </div>
                </Field>
              </div>
              <Field label={t('不走代理的地址', 'Bypass proxy for')} hint={t('逗号分隔，如 *.example.com；本机地址总是直连', 'Comma-separated, e.g. *.example.com. Local addresses always connect directly')}>
                <Input className="font-mono text-[12px]" value={f.bypass} onChange={(e) => set({ bypass: e.target.value })} />
              </Field>
              <Field
                label={t('期望地区', 'Expected region')}
                hint={t('两位国家或地区代码，如 PH；可填多个。出口不符时不打开浏览器', "Two-letter country or region code, e.g. PH; several allowed. The browser won't open if the exit IP doesn't match")}
              >
                <Input value={f.expectCountry} placeholder={off ? '' : t('不限', 'Any')} onChange={(e) => set({ expectCountry: e.target.value })} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('时区', 'Time zone')} hint={t('与出口 IP 不一致是常见的风控信号', "A time zone that doesn't match the exit IP is a common risk signal")}>
                  <div className="flex gap-2">
                    <Select
                      aria-label={t('时区来源', 'Time zone source')}
                      className="w-[120px] shrink-0"
                      value={tzMode}
                      onChange={(e) => set({ timezone: e.target.value === 'custom' ? 'Asia/Manila' : TZ_FOLLOW[e.target.value as 'system' | 'exit'] })}
                    >
                      <option value="system">{t('跟随系统', 'Follow system')}</option>
                      <option value="exit">{t('跟随出口 IP', 'Follow exit IP')}</option>
                      <option value="custom">{t('指定', 'Custom')}</option>
                    </Select>
                    {tzMode === 'custom' && (
                      <Input
                        aria-label={t('时区', 'Time zone')}
                        className="font-mono text-[12px]"
                        value={f.timezone}
                        placeholder={t('如 Asia/Manila', 'e.g. Asia/Manila')}
                        onChange={(e) => set({ timezone: e.target.value })}
                      />
                    )}
                  </div>
                </Field>
                <Field label={t('语言', 'Language')} hint={t('页面看到的语言与 Accept-Language', 'The language pages see, and Accept-Language')}>
                  <Input value={f.language} placeholder={off ? '' : t('跟随系统，如 en-PH', 'Follow system, e.g. en-PH')} onChange={(e) => set({ language: e.target.value })} />
                </Field>
              </div>
            </fieldset>

            <div className="border-t border-line pt-3">
              <Field
                label={t('出口检查地址（所有代理共用）', 'Exit check URL (shared by all proxies)')}
                hint={t(
                  '返回 IP、国家、时区的 JSON。用代理时打开浏览器先查，会把出口 IP 发给该服务；留空不查（这时不能设期望地区和时区跟随出口）',
                  "Returns JSON with IP, country and time zone. With a proxy, it's checked before the browser opens, which sends the exit IP to that service. Leave empty to skip (then expected region and time zone following the exit IP are unavailable)",
                )}
              >
                <Input
                  className="font-mono text-[12px]"
                  value={net.ipCheckUrl}
                  placeholder={t('不检查', 'No check')}
                  onChange={(e) => update((d) => void (d.browser.network.ipCheckUrl = e.target.value))}
                />
              </Field>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 border-t border-line px-4 py-3">
          <span className={active.error ? 'min-w-0 flex-1 text-[12px] text-red-400' : 'min-w-0 flex-1 text-[12px] text-slate-500'}>
            {active.error ?? t(`${footer}（下次打开浏览器时生效）`, `${footer} (takes effect the next time the browser opens)`)}
          </span>
          {browser.open && (
            <Button
              className="shrink-0"
              disabled={!idle || !!active.error}
              title={idle ? t('按现在的选择重新打开浏览器', 'Reopen the browser with the current choice') : t('流程运行中，不能重开浏览器', "A flow is running; can't reopen the browser")}
              onClick={async () => {
                await flush();
                await run(() => api().openBrowser());
              }}
            >
              <RotateCw size={14} />
              {t('重新打开浏览器', 'Reopen browser')}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
