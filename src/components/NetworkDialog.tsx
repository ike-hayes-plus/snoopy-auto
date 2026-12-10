/**
 * 网络设置：左边列出“直连”和存下的代理，点哪个就用哪个，右边显示它的设置（直连没有可设置的项，显示为空且不可编辑）。
 * 选择在下次打开浏览器时生效（顶栏的切换在空闲时自动重开浏览器，这里有“重新打开浏览器”按钮）。
 * 代理的各项都可用 {{变量}}：账号覆盖变量，就能让每个账号走自己的代理。
 */
import { Copy, Globe, Plus, RotateCw, Trash2, X } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { proxyLabel, resolveNetwork, resolveProxy } from '../../shared/network';
import type { ProxyProfile } from '../../shared/types';
import { resolveAccount, variablesFor } from '../../shared/variables';
import { api } from '../lib/api';
import { newProxy } from '../lib/factory';
import { useStore } from '../store';
import { Button, cx, Field, IconButton, Input, Select } from './ui';

const TZ_FOLLOW = { system: '', exit: 'auto' } as const;
const EMPTY: ProxyProfile = { id: '', name: '', proxy: '', username: '', password: '', bypass: '', expectCountry: '', timezone: '', language: '' };

export function NetworkDialog({ onClose }: { onClose(): void }) {
  const { config, update, flush, browser, runner, run } = useStore();
  const net = config.browser.network;
  const idle = runner.status === 'idle';
  const selected = net.proxies.find((p) => p.id === net.activeProxyId) ?? null;
  const missing = !!net.activeProxyId && !selected;

  // 按当前账号的变量即时校验，和打开浏览器时的取值一致
  const variables = useMemo(() => {
    const account = resolveAccount(config.accounts, browser.open ? browser.accountId : config.activeAccountId);
    return account ? variablesFor(config.variables, account) : config.variables;
  }, [config.accounts, config.variables, config.activeAccountId, browser.open, browser.accountId]);
  const problemOf = (p: ProxyProfile) => {
    try {
      resolveProxy(p, net.ipCheckUrl, variables);
      return null;
    } catch (e) {
      return (e as Error).message.replace(/^代理「[^」]*」：/, '');
    }
  };
  const active = useMemo(() => {
    try {
      return { error: null, plan: resolveNetwork(net, variables) };
    } catch (e) {
      return { error: (e as Error).message, plan: null };
    }
  }, [net, variables]);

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
    if (!confirm(`删除代理「${proxyLabel(p)}」？删除后改为直连。`)) return;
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
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-8 whitespace-normal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label="网络" className="flex max-h-[760px] w-full max-w-[780px] flex-col overflow-hidden rounded-lg border border-line bg-panel shadow-2xl">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <Globe size={16} className="shrink-0 text-blue-400" />
          <h2 className="shrink-0 text-[15px] font-semibold text-slate-100">网络</h2>
          {browser.open && (
            <span className="ml-3 min-w-0 truncate text-[12px] text-slate-400">
              当前浏览器：{browser.network?.proxy ? `代理「${browser.network.name ?? ''}」` : '直连'}
              {exit && `，出口 ${exit.ip}（${exit.country || '未知地区'}${exit.timezone ? `，${exit.timezone}` : ''}）`}
            </span>
          )}
          <IconButton className="ml-auto" title="关闭（Esc）" onClick={onClose}>
            <X size={16} />
          </IconButton>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* 左：选择 */}
          <div className="flex w-[230px] shrink-0 flex-col border-r border-line">
            <div role="radiogroup" aria-label="代理或直连" className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
              {item('', '直连', '不走代理', null)}
              {net.proxies.map((p) => item(p.id, proxyLabel(p), p.proxy.trim() || '没有填代理地址', problemOf(p)))}
              {missing && <p className="px-2.5 py-1 text-[11.5px] text-red-400">选中的代理已被删除，请重新选择</p>}
            </div>
            <div className="flex gap-1.5 border-t border-line p-2">
              <Button className="h-7 flex-1 px-2" onClick={() => add()}>
                <Plus size={14} />
                新建
              </Button>
              <Button className="h-7 px-2" disabled={!selected} title="复制当前代理（如换一个 sid 得到另一条线路）" onClick={() => selected && add({ ...selected, name: `${proxyLabel(selected)} 副本` })}>
                <Copy size={14} />
                复制
              </Button>
              <IconButton className="text-red-400" title="删除当前代理" disabled={!selected} onClick={() => selected && remove(selected)}>
                <Trash2 size={14} />
              </IconButton>
            </div>
          </div>

          {/* 右：所选的设置 */}
          <div className="min-w-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
            <p className="text-[12px] leading-relaxed text-slate-500">
              {off
                ? '直连：不走代理，不检查出口，时区与语言跟随系统，没有可设置的项。'
                : '代理连不上时页面打不开，不会改用直连；开代理时 WebRTC 只走代理。各项都可用 {{变量}}，在账号里覆盖变量就能让每个账号走自己的代理。'}
            </p>
            <fieldset disabled={off} className={cx('space-y-3', off && 'opacity-50')}>
              <Field label="名称">
                <Input value={f.name} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label="代理地址" hint="http://主机:端口 或 socks5://主机:端口">
                <Input className="font-mono text-[12px]" value={f.proxy} placeholder={off ? '' : 'http://主机:端口'} onChange={(e) => set({ proxy: e.target.value })} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="账号" hint="SOCKS 代理不支持账号密码">
                  <Input value={f.username} onChange={(e) => set({ username: e.target.value })} />
                </Field>
                <Field label="密码" hint="建议填 {{变量}}，引用“密码”类变量">
                  <Input type="password" value={f.password} onChange={(e) => set({ password: e.target.value })} />
                </Field>
              </div>
              <Field label="不走代理的地址" hint="逗号分隔，如 *.example.com；本机地址总是直连">
                <Input className="font-mono text-[12px]" value={f.bypass} onChange={(e) => set({ bypass: e.target.value })} />
              </Field>
              <Field label="期望地区" hint="两位国家或地区代码，如 PH；可填多个。出口不符时不打开浏览器">
                <Input value={f.expectCountry} placeholder={off ? '' : '不限'} onChange={(e) => set({ expectCountry: e.target.value })} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="时区" hint="与出口 IP 不一致是常见的风控信号">
                  <div className="flex gap-2">
                    <Select
                      aria-label="时区来源"
                      className="w-[120px] shrink-0"
                      value={tzMode}
                      onChange={(e) => set({ timezone: e.target.value === 'custom' ? 'Asia/Manila' : TZ_FOLLOW[e.target.value as 'system' | 'exit'] })}
                    >
                      <option value="system">跟随系统</option>
                      <option value="exit">跟随出口 IP</option>
                      <option value="custom">指定</option>
                    </Select>
                    {tzMode === 'custom' && <Input aria-label="时区" className="font-mono text-[12px]" value={f.timezone} placeholder="如 Asia/Manila" onChange={(e) => set({ timezone: e.target.value })} />}
                  </div>
                </Field>
                <Field label="语言" hint="页面看到的语言与 Accept-Language">
                  <Input value={f.language} placeholder={off ? '' : '跟随系统，如 en-PH'} onChange={(e) => set({ language: e.target.value })} />
                </Field>
              </div>
            </fieldset>

            <div className="border-t border-line pt-3">
              <Field label="出口检查地址（所有代理共用）" hint="返回 IP、国家、时区的 JSON。用代理时打开浏览器先查，会把出口 IP 发给该服务；留空不查（这时不能设期望地区和时区跟随出口）">
                <Input
                  className="font-mono text-[12px]"
                  value={net.ipCheckUrl}
                  placeholder="不检查"
                  onChange={(e) => update((d) => void (d.browser.network.ipCheckUrl = e.target.value))}
                />
              </Field>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 border-t border-line px-4 py-3">
          <span className={active.error ? 'min-w-0 flex-1 text-[12px] text-red-400' : 'min-w-0 flex-1 text-[12px] text-slate-500'}>
            {active.error ?? `${active.plan?.proxy ? `将经 ${active.plan.proxy.server} 访问${active.plan.checkUrl ? '，打开时检查出口' : ''}` : '直连'}（下次打开浏览器时生效）`}
          </span>
          {browser.open && (
            <Button
              className="shrink-0"
              disabled={!idle || !!active.error}
              title={idle ? '按现在的选择重新打开浏览器' : '流程运行中，不能重开浏览器'}
              onClick={async () => {
                await flush();
                await run(() => api().openBrowser());
              }}
            >
              <RotateCw size={14} />
              重新打开浏览器
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
