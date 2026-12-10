/**
 * 网络设置：代理、出口检查、时区与语言。改动在下次打开浏览器时生效。
 * 各项都可用 {{变量}}：账号覆盖变量，就能让每个账号走自己的代理。
 */
import { Globe, RotateCw, X } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { resolveNetwork } from '../../shared/network';
import type { NetworkSettings } from '../../shared/types';
import { resolveAccount, variablesFor } from '../../shared/variables';
import { api } from '../lib/api';
import { useStore } from '../store';
import { Button, Field, IconButton, Input, Select } from './ui';

const TZ_FOLLOW = { system: '', exit: 'auto' } as const;

export function NetworkDialog({ onClose }: { onClose(): void }) {
  const { config, update, flush, browser, runner, run } = useStore();
  const net = config.browser.network;
  const set = (patch: Partial<NetworkSettings>) => update((d) => void Object.assign(d.browser.network, patch));
  const idle = runner.status === 'idle';

  // 按当前账号的变量即时校验，和打开浏览器时的取值一致
  const problem = useMemo(() => {
    const account = resolveAccount(config.accounts, browser.open ? browser.accountId : config.activeAccountId);
    try {
      const plan = resolveNetwork(net, account ? variablesFor(config.variables, account) : config.variables);
      return { error: null, plan };
    } catch (e) {
      return { error: (e as Error).message, plan: null };
    }
  }, [net, config.accounts, config.variables, config.activeAccountId, browser.open, browser.accountId]);

  const tzMode = net.timezone === TZ_FOLLOW.system ? 'system' : net.timezone.toLowerCase() === TZ_FOLLOW.exit ? 'exit' : 'custom';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const exit = browser.network?.exit;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-8" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="flex max-h-[720px] w-full max-w-[560px] flex-col overflow-hidden rounded-lg border border-line bg-panel shadow-2xl">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <Globe size={16} className="text-blue-400" />
          <h2 className="text-[15px] font-semibold text-slate-100">网络</h2>
          <IconButton className="ml-auto" title="关闭（Esc）" onClick={onClose}>
            <X size={16} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          <p className="text-[12px] leading-relaxed text-slate-500">
            属于当前方案，下次打开浏览器时生效。各项都可用 {'{{变量}}'}，在账号里覆盖变量就能让每个账号走自己的代理。代理连不上时页面打不开，不会改用直连；开代理时 WebRTC 只走代理。
          </p>
          {browser.open && (
            <div className="rounded-md border border-line bg-black/20 px-3 py-2 text-[12px] text-slate-300">
              当前浏览器：{browser.network?.proxy ? `代理 ${browser.network.proxy}` : '直连'}
              {exit && (
                <span className="text-slate-400">
                  ，出口 {exit.ip}（{exit.country || '未知地区'}
                  {exit.timezone ? `，${exit.timezone}` : ''}）
                </span>
              )}
            </div>
          )}

          <Field label="代理" hint="http://主机:端口 或 socks5://主机:端口；留空为直连">
            <Input className="font-mono text-[12px]" value={net.proxy} placeholder="留空为直连" onChange={(e) => set({ proxy: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="代理账号" hint="SOCKS 代理不支持账号密码">
              <Input value={net.proxyUsername} onChange={(e) => set({ proxyUsername: e.target.value })} />
            </Field>
            <Field label="代理密码" hint="建议填 {{变量}}，引用“密码”类型的变量">
              <Input type="password" value={net.proxyPassword} onChange={(e) => set({ proxyPassword: e.target.value })} />
            </Field>
          </div>
          <Field label="不走代理的地址" hint="逗号分隔，如 *.example.com；本机地址总是直连">
            <Input className="font-mono text-[12px]" value={net.proxyBypass} onChange={(e) => set({ proxyBypass: e.target.value })} />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="期望地区" hint="两位国家或地区代码，如 PH；可填多个。出口不符时不打开浏览器">
              <Input value={net.expectCountry} placeholder="不限" onChange={(e) => set({ expectCountry: e.target.value })} />
            </Field>
            <Field label="出口检查地址" hint="返回 IP、国家、时区的 JSON。开代理、设了期望地区或时区跟随出口时才查；会把出口 IP 发给该服务">
              <Input className="font-mono text-[12px]" value={net.ipCheckUrl} placeholder="不检查" onChange={(e) => set({ ipCheckUrl: e.target.value })} />
            </Field>
          </div>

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
                {tzMode === 'custom' && <Input aria-label="时区" className="font-mono text-[12px]" value={net.timezone} placeholder="如 Asia/Manila" onChange={(e) => set({ timezone: e.target.value })} />}
              </div>
            </Field>
            <Field label="语言" hint="页面看到的语言与 Accept-Language">
              <Input value={net.language} placeholder="跟随系统，如 en-PH" onChange={(e) => set({ language: e.target.value })} />
            </Field>
          </div>
        </div>
        <div className="flex items-center gap-2 border-t border-line px-4 py-3">
          <span className={problem.error ? 'min-w-0 flex-1 text-[12px] text-red-400' : 'min-w-0 flex-1 text-[12px] text-slate-500'}>
            {problem.error ??
              (problem.plan?.proxy
                ? `将经 ${problem.plan.proxy.server} 访问${problem.plan.checkUrl ? '，打开时检查出口' : ''}`
                : problem.plan?.checkUrl
                  ? '直连，打开时检查出口'
                  : '直连')}
          </span>
          {browser.open && (
            <Button
              className="shrink-0"
              disabled={!idle || !!problem.error}
              title={idle ? '按新设置重新打开浏览器' : '流程运行中，不能重开浏览器'}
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
