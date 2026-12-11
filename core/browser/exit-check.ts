/**
 * 出口检查：在页面里（经同一代理）访问查 IP 的地址，记下出口；地区不符或时区跟随出口却查不到时报错。
 * 时区跟随出口（timezone = auto）时按查到的出口设好时区与语言。应用与命令行共用。
 */
import { exitProblem, parseExitInfo, regionOf, type ExitInfo, type NetworkPlan } from '../../shared/network';
import type { BrowserSession } from './sessions';
import { t } from '../../shared/i18n';

export async function checkExit(session: BrowserSession, plan: NetworkPlan & { checkUrl: string }): Promise<ExitInfo> {
  let exit: ExitInfo;
  try {
    const res = await session.page.goto(plan.checkUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    if (!res) throw new Error(t('没有响应', 'No response'));
    if (!res.ok()) throw new Error(
        t(
          `返回 ${res.status()}${res.status() === 407 ? '（代理账号或密码不对）' : ''}`,
          `Returned ${res.status()}${res.status() === 407 ? ' (wrong proxy username or password)' : ''}`,
        ),
      );
    exit = parseExitInfo(JSON.parse(await res.text()));
  } catch (e) {
    const msg = (e as Error).message.split('\n')[0] ?? '';
    throw new Error(
      t(
        `出口检查失败：${msg}${plan.proxy && /PROXY|TUNNEL|ERR_/.test(msg) ? '。代理连不上，或账号密码不对' : ''}`,
        `Exit check failed: ${msg}${plan.proxy && /PROXY|TUNNEL|ERR_/.test(msg) ? ". Can't reach the proxy, or the username or password is wrong" : ''}`,
      ),
    );
  } finally {
    await session.page.goto('about:blank').catch(() => undefined);
  }
  const problem = exitProblem(plan, exit);
  if (problem) throw new Error(problem);
  if (plan.timezone === 'auto') await session.setRegion(regionOf(plan, exit));
  return exit;
}
