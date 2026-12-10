/**
 * 内置包「百家乐 · 下注」：选边与注码、下注决策、投注结算、回测。依赖「百家乐」。
 * 第一期是原来的场景示例原样搬入；第二期按 docs/packs.md 第 14、15 节改为可切换的策略、风控与面板。
 */
import backtest from './backtest.js?raw';
import chips from './chips.js?raw';
import kelly from './kelly.js?raw';
import settle from './settle.js?raw';
import stats from './stats.js?raw';
import strategyLib from './strategy-lib.js?raw';
import strategy from './strategy.js?raw';

const library = (id: string, name: string, code: string) => ({ id, name, code, timing: 'library' });
const compute = (id: string, name: string, code: string) => ({ id, name, code, timing: 'compute' });

export default {
  id: 'baccarat-bet',
  name: '百家乐 · 下注',
  description: '下注：选边与注码（库「策略」）、下注决策、投注结算、回测。投注区与筹码的组件名写在「下注决策」里（第二期改为变量）',
  requires: ['baccarat'],
  scripts: [
    library('kelly', '凯利', kelly),
    library('chips', '筹码', chips),
    library('stats', '统计', stats),
    library('strategy', '策略', strategyLib),
    compute('decide', '下注决策', strategy),
    compute('settle', '投注结算', settle),
    compute('backtest', '回测', backtest),
  ],
};
