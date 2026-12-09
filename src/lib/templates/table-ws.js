// 场景示例：把 WebSocket 推送整理后写入运行数据 table，交给库「台桌适配」读取
// 需“页面加载前注入”，并在“打开网页”步骤之前应用（或勾选“打开浏览器时自动注入”）
// ↓ 消息类型与字段名均为示例，按实际协议修改；协议不同只改这里和「台桌适配」，策略不用动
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
        // 进桌：历史结果（本靴，旧在前）、已发出的牌、余额
        Object.assign(table, { shoe: msg.shoeId, history: msg.history || [], cards: msg.cards || [], balance: msg.balance });
      } else if (msg.type === 'newRound') {
        Object.assign(table, { roundId: msg.roundId, status: 'betting', endsAt: Date.now() + msg.countdown * 1000, bets: {}, result: null });
      } else if (msg.type === 'bets') {
        table.bets = msg.bets; // 各投注区的总额或人数，如 { banker: 1200, player: 800, tie: 50 }
      } else if (msg.type === 'stopBet') {
        table.status = 'dealing';
      } else if (msg.type === 'settle') {
        Object.assign(table, { status: 'result', result: msg.result, bankerPair: msg.bankerPair, playerPair: msg.playerPair, bankerPoint: msg.bankerPoint });
        table.history = [...table.history, msg.result];
        table.roundCards = msg.cards || []; // 本局开出的牌
        table.cards = [...table.cards, ...table.roundCards];
      } else if (msg.type === 'balance') {
        table.balance = msg.balance;
      } else if (msg.type === 'shuffle') {
        Object.assign(table, { shoe: msg.shoeId ?? (table.shoe ?? 0) + 1, history: [], cards: [] }); // 换靴
      } else return;
      save();
    });
  }
};
