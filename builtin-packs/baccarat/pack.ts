/**
 * 内置包「百家乐」（游戏 · 研究）：台桌数据的统一格式、按牌靴精确计算概率与期望、开奖记录与牌靴统计、期望扫描、只读面板。
 * 不含任何下注的东西：只引用这个包的方案从配置上就下不了注。
 */
import payout from './payout.js?raw';
import probability from './probability.js?raw';
import record from './record.js?raw';
import roads from './roads.js?raw';
import scan from './scan.js?raw';
import shoe from './shoe.js?raw';
import signals from './signals.js?raw';
import table from './table.js?raw';

const library = (id: string, name: string, code: string) => ({ id, name, code, timing: 'library' });
const compute = (id: string, name: string, code: string) => ({ id, name, code, timing: 'compute' });
const number = (id: string, name: string, value: string, description: string, min?: number, max?: number) => ({ id, name, value, kind: 'number', description, min, max });

export default {
  id: 'baccarat',
  name: '百家乐',
  description:
    '研究：台桌数据统一格式、按牌靴计算概率与期望、开奖记录与牌靴统计、期望扫描。厂商包按约定把台桌数据写入运行数据 table（字段见库「台桌」的说明），开奖后运行计算「开奖记录」',
  variables: [
    number('decks', '副数', '8', '牌靴的副数：在线真人台绝大多数是 8 副（牌靴统计的 maxRank 超过 24 即可排除 6 副）', 1, 8),
    number('tieOdds', '和赔率', '8', '和的净赔率', 0),
    number('pairOdds', '对子赔率', '11', '庄对、闲对的净赔率', 0),
    number('rebate', '返水', '0', '平台按流水返还的比例（%，如 0.8）。期望含返水；退回的注不算流水。平台对边注不返水时，按实际情况决定填不填', 0, 5),
    number('cut', '切牌剩余', '14', '期望扫描：剩几张换靴（从牌靴统计的 unseen 得到）', 6),
    number('burn', '烧牌', '0', '期望扫描：开靴烧掉、不亮出的张数', 0),
    number('miss', '漏局比例', '0', '期望扫描：漏看的局占几成（0–1）', 0, 1),
    number('shoes', '扫描靴数', '2000', '期望扫描：模拟多少靴', 1),
    number('seed', '扫描种子', '1', '期望扫描：同一个种子结果相同'),
  ],
  scripts: [
    library('table', '台桌', table),
    library('probability', '胜率', probability),
    library('payout', '派彩规则', payout),
    library('shoe', '牌靴', shoe),
    library('roads', '路单', roads),
    library('signals', '形态', signals),
    compute('record', '开奖记录', record),
    compute('scan', '期望扫描', scan),
  ],
  datasets: ['开奖', '牌靴'],
  panel: {
    title: '百家乐 · 研究',
    sections: [
      {
        title: '当前',
        readouts: [{ label: '开奖记录后更新（期望为下一局，单位 %）', data: '百家乐', fields: ['桌', '靴', '局', '剩余', '完整', '校验', '期望.庄', '期望.闲', '期望.和', '期望.庄对', '期望.闲对'] }],
      },
      { title: '赔率', controls: ['副数', '和赔率', '对子赔率', '返水'] },
      {
        title: '切牌深度（只算完整且看到最后一局的靴）',
        stats: { dataset: '牌靴', value: 'unseen', groupBy: '', filter: { field: 'usable', value: 'true' }, chart: false },
      },
      { title: '漏局（按靴）', stats: { dataset: '牌靴', value: 'missed', groupBy: 'complete', chart: false } },
      { title: '期望扫描', controls: ['切牌剩余', '烧牌', '漏局比例', '扫描靴数', '扫描种子'] },
    ],
    actions: [
      { label: '开始', run: 'start' },
      { label: '停止', run: 'stop' },
      { label: '运行期望扫描', runScript: 'scan' },
    ],
  },
};
