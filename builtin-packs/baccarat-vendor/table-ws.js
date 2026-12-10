// 示例厂商：把 WebSocket 推送整理后按约定写入运行数据 table，交给「百家乐」包的库「台桌」读取（字段约定见「台桌」的说明）。
// 这是写新厂商包的起点：复制为本地包，按实际协议改消息类型和字段名。需“页面加载前注入”（本包已设为打开浏览器时自动注入）。
// 要点：
//   - 每次进桌换一个新的 seat；进桌时本局已经开始的，partial 记为 true（这局的牌可能不全）
//   - 拿不准离开期间换没换靴时，就当成新靴（shoe 换新值、cards 清空）：弄错靴会把别的靴的牌扣进来，概率全错
//   - 每局开始清空本局的牌，避免同一张牌扣两次
const table = { history: [], cards: [] };
const save = () => snoopy.set('table', table, { ttl: 10 * 60_000 }); // 10 分钟没有推送视为失效

const NativeWebSocket = window.WebSocket;
window.WebSocket = class extends NativeWebSocket {
  constructor(url, protocols) {
    super(url, protocols);
    this.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data); // 二进制、前缀、压缩等需自行解析
      } catch {
        return;
      }
      if (msg.type === 'tableInfo') {
        // 进桌：桌号、本靴历史结果（旧在前）、已发出的牌、余额；本局已开始时这局不完整
        Object.assign(table, {
          tableId: msg.tableId,
          tableName: msg.tableName,
          shoe: msg.shoeId,
          index: msg.roundIndex ?? null,
          history: msg.history || [],
          cards: msg.cards || [],
          balance: msg.balance,
          seat: `${Date.now()}`,
          partial: msg.status !== 'idle',
          caps: { cards: true, countdown: true },
        });
      } else if (msg.type === 'newRound') {
        Object.assign(table, {
          roundId: msg.roundId,
          index: msg.roundIndex ?? (table.index ?? 0) + 1,
          status: 'betting',
          endsAt: Date.now() + msg.countdown * 1000,
          bets: {},
          result: null,
          roundCards: [],
          partial: false,
        });
      } else if (msg.type === 'bets') {
        table.bets = msg.bets; // 各投注区的总额或人数，如 { banker: 1200, player: 800, tie: 50 }
      } else if (msg.type === 'stopBet') {
        table.status = 'dealing';
      } else if (msg.type === 'settle') {
        Object.assign(table, { status: 'result', result: msg.result, bankerPair: msg.bankerPair, playerPair: msg.playerPair, bankerPoint: msg.bankerPoint });
        table.history = [...table.history, msg.result];
        table.roundCards = msg.cards || []; // 本局的牌，按发牌顺序：闲、庄、闲、庄、补牌
        table.cards = [...table.cards, ...table.roundCards];
      } else if (msg.type === 'balance') {
        table.balance = msg.balance;
      } else if (msg.type === 'shuffle') {
        Object.assign(table, { shoe: msg.shoeId ?? `${table.shoe ?? 0}+`, index: 0, history: [], cards: [], verified: true }); // 换靴
      } else return;
      save();
    });
  }
};
