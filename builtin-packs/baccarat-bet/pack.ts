/**
 * 内置包「百家乐 · 下注」：可切换的投注策略、注码与风控、投注结算（核对平台输赢）、回测、子流程「每局下注」、面板。依赖「百家乐」。
 *
 * 策略是名为「策略·<名称>」的库，导出 pick(ctx, params) 返回候选 [{ area, kind, reason }]；
 * 新建一个这样的库，它就会出现在面板的“投注策略”里，下注决策、回测、面板都不用改。
 * 策略自己的参数声明为变量，名称以“<名称>·”开头，面板只显示当前所选策略的参数。
 *
 * 投注区与筹码按组件名点击：变量「投注区组件」（庄,闲,和,庄对,闲对 的顺序，没有的留空）与「筹码组件」（{面额} 换成面额），
 * 厂商的下注包按这个约定给组件起名，或由方案改这两个变量。筹码面额由方案按台子填。
 */
import backtest from './backtest.js?raw';
import bet from './bet.js?raw';
import chips from './chips.js?raw';
import clearRisk from './clear-risk.js?raw';
import decide from './decide.js?raw';
import kelly from './kelly.js?raw';
import settle from './settle.js?raw';
import stats from './stats.js?raw';
import strategyEv from './strategy-ev.js?raw';
import strategySignals from './strategy-signals.js?raw';

const library = (id: string, name: string, code: string) => ({ id, name, code, timing: 'library' });
const compute = (id: string, name: string, code: string) => ({ id, name, code, timing: 'compute' });
const number = (id: string, name: string, value: string, description: string, min?: number, max?: number) => ({ id, name, value, kind: 'number', description, min, max });
const text = (id: string, name: string, value: string, description: string) => ({ id, name, value, kind: 'text', description });
const table = (path: string, value: string, negate = false) => ({ kind: 'data', key: 'table', path, op: 'equals', value, negate });

export default {
  id: 'baccarat-bet',
  name: '百家乐 · 下注',
  description:
    '可切换的投注策略（库「策略·…」）、注码与风控、投注结算（核对平台的实际输赢）、回测。厂商进桌后调用子流程「每局下注」；观察模式即纸面下注。投注区与筹码组件名、筹码面额见变量',
  requires: ['baccarat'],
  variables: [
    { id: 'strategy', name: '投注策略', value: '策略·按期望', kind: 'library', prefix: '策略·', description: '从名为「策略·…」的库中选' },
    { id: 'sizing', name: '注码方式', value: '凯利', kind: 'select', options: ['凯利', '固定'], description: '凯利：按优势与专用本金算；固定：每注固定注码（期望为负的娱乐注总是固定注码）' },
    number('kelly', '凯利倍数', '0.5', '0.5 为半凯利；上限 0.5（全凯利波动太大，且对概率误差很敏感）', 0, 0.5),
    number('fixed', '固定注码', '10', '注码方式为“固定”时每注的金额；娱乐注也用它', 0),
    number('keepalive', '保活间隔', '0', '连续这么多局没下注时，下一局在庄或闲下最小注，避免被移出桌台；0 为不下保活注', 0),
    number('bankroll', '专用本金', '10000', '凯利按它算，不看平台余额（没钱的账号也能纸面跑）；只拿可以全部输掉的钱', 0),
    number('roundCap', '单局上限', '5', '一局合计不超过专用本金的百分之几', 0, 100),
    number('mainMin', '主注最小', '10', '庄、闲的最低注', 0),
    number('mainMax', '主注最大', '0', '庄、闲的限红，0 为不限', 0),
    number('sideMin', '边注最小', '10', '和、庄对、闲对的最低注', 0),
    number('sideMax', '边注最大', '0', '和、对子的限红，0 为不限', 0),
    number('countdown', '最短倒计时', '3', '下注剩余秒数少于这个数时不下', 0),
    number('pauseZ', '偏差暂停线', '3', '实盘时平台实际盈亏比期望低这么多个标准差（至少 30 局）就风控暂停', 0),
    text('areas', '投注区组件', '庄,闲,和,庄对,闲对', '庄、闲、和、庄对、闲对 各自的组件名，逗号分隔；没有的留空（如“庄,闲,和,,”），这个区就不下'),
    text('chips', '筹码面额', '10,50,100,500,1000', '台子的筹码面额，逗号分隔'),
    text('chipName', '筹码组件', '筹码{面额}', '筹码的组件名，{面额} 换成面额'),
    number('evMin', '按期望·阈值', '0', '期望（含返水）至少多少 % 才下'),
    text('evAreas', '按期望·投注区', '庄,闲,和,庄对,闲对', '只在这些区下'),
    number('dragon', '形态·长龙', '4', '连开几局算长龙', 2),
    number('pingpong', '形态·单跳', '4', '交替几局算单跳', 2),
    number('crowd', '形态·跟多倍数', '1.3', '跟投注多的一方：多的一方至少是另一方的几倍', 1),
    text('source', '回测数据', '模拟', '“模拟”按牌靴随机发牌；或数据集名，如“开奖”'),
    number('btShoes', '回测靴数', '20', '模拟多少靴', 1),
    number('btSeed', '回测种子', '1', '同一个种子结果相同'),
  ],
  scripts: [
    library('kelly', '凯利', kelly),
    library('chips', '筹码', chips),
    library('stats', '统计', stats),
    library('bet', '下注', bet),
    library('strategy-ev', '策略·按期望', strategyEv),
    library('strategy-signals', '策略·形态', strategySignals),
    compute('decide', '下注决策', decide),
    compute('settle', '投注结算', settle),
    compute('backtest', '回测', backtest),
    compute('clear-risk', '解除风控', clearRisk),
  ],
  flows: [
    {
      id: 'round',
      name: '每局下注',
      repeat: { mode: 'forever' },
      steps: [
        { id: 'wait-bet', name: '等可以下注', type: 'wait', condition: table('status', 'betting'), timeoutMs: 0, pollIntervalMs: 200 },
        { id: 'decide', name: '下注决策', type: 'compute', scriptId: 'decide', saveAs: 'decision' },
        { id: 'click', name: '下注（点筹码、点投注区）', type: 'clickPlan', key: 'decision', path: 'plan', intervalMs: 300, observed: true, onFailure: { policy: 'skip' } },
        { id: 'wait-result', name: '等开奖', type: 'wait', condition: table('status', 'result'), timeoutMs: 0, pollIntervalMs: 200 },
        { id: 'record', name: '开奖记录', type: 'compute', scriptId: 'baccarat:record' },
        { id: 'settle', name: '投注结算', type: 'compute', scriptId: 'settle' },
        { id: 'wait-next', name: '等下一局', type: 'wait', condition: table('status', 'result', true), timeoutMs: 0, pollIntervalMs: 200 },
      ],
      unattended: {
        enabled: true,
        checkIntervalMs: 1000,
        rules: [
          {
            id: 'risk',
            name: '风控暂停（查清原因后在面板上解除）',
            condition: { kind: 'data', key: '风控', path: '暂停', op: 'equals', value: 'true' },
            action: 'human',
            humanWaitMs: 0,
          },
        ],
      },
    },
  ],
  panel: {
    title: '百家乐 · 下注',
    sections: [
      { title: '下注', observeToggle: true, controls: ['投注策略', '注码方式', '凯利倍数', '固定注码', '保活间隔'] },
      { title: '策略参数', paramsOf: '投注策略' },
      { title: '资金与风控', controls: ['专用本金', '单局上限', '主注最小', '主注最大', '边注最小', '边注最大', '最短倒计时', '偏差暂停线'] },
      {
        title: '当前',
        readouts: [
          { label: '本局决策', data: '下注', fields: ['局', '模式', '策略', '决策', '理由'] },
          { label: '风控', data: '风控', fields: ['暂停', '原因'] },
        ],
      },
      {
        title: '成绩（期望不含返水；z 长期在 ±2 以内说明计算、数据和执行都对）',
        readouts: [
          { label: '纸面（实际为计算盈亏）', data: '下注成绩', fields: ['纸面.局数', '纸面.期望', '纸面.实际', '纸面.z', '纸面.结论'] },
          { label: '实盘（实际为平台盈亏）', data: '下注成绩', fields: ['实盘.局数', '实盘.未确认', '实盘.核对局数', '实盘.期望', '实盘.实际', '实盘.计算盈亏', '实盘.z', '实盘.结论'] },
        ],
        stats: { dataset: '投注', value: 'ev', label: '期望', groupBy: 'mode', chart: true },
      },
      { title: '台子', controls: ['投注区组件', '筹码面额', '筹码组件'] },
      { title: '回测（也用「百家乐」面板里的副数、切牌剩余、烧牌、漏局比例）', controls: ['回测数据', '回测靴数', '回测种子'] },
    ],
    actions: [
      { label: '开始', run: 'start' },
      { label: '停止', run: 'stop' },
      { label: '运行回测', runScript: 'backtest' },
      { label: '解除风控', runScript: 'clear-risk' },
    ],
  },
};
