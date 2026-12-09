// 库「路单」：大路与三条下三路（大眼仔、小路、曱甴路）、问路。结果序列为 'B' 庄 / 'P' 闲 / 'T' 和，旧在前
// 按逻辑列计算：同方连赢一直往下记，不做“长龙拐弯”（拐弯只影响画法，不影响下三路）

/** 大路：columns 为列数组，每格 { side, ties }（ties 为这格之后开的和局数）；leadingTies 为第一格之前的和局数 */
exports.bigRoad = (results) => {
  const columns = [];
  let leadingTies = 0;
  for (const r of results) {
    const col = columns[columns.length - 1];
    if (r === 'T') {
      if (col) col[col.length - 1].ties++;
      else leadingTies++;
    } else if (r === 'B' || r === 'P') {
      if (col && col[0].side === r) col.push({ side: r, ties: 0 });
      else columns.push([{ side: r, ties: 0 }]);
    } else throw new Error(`无法识别的结果：${r}（应为 B / P / T）`);
  }
  return { columns, leadingTies };
};

/**
 * 下三路：offset 1 大眼仔、2 小路、3 曱甴路。返回 'red' / 'blue' 序列（红为“齐整”，蓝为“不齐”）
 * 新起一列：比较前一列与再往前 offset 列的长度，相同为红；
 * 同列往下：看往前 offset 列同一行，有为红；该列恰好少这一格为蓝；更短（直落）为红
 */
exports.derived = (columns, offset) => {
  const out = [];
  columns.forEach((col, c) => {
    for (let r = 0; r < col.length; r++) {
      if (c < offset || (c === offset && r === 0)) continue;
      if (r === 0) out.push(columns[c - 1].length === columns[c - 1 - offset].length ? 'red' : 'blue');
      else {
        const ref = columns[c - offset];
        out.push(ref.length > r ? 'red' : ref.length === r ? 'blue' : 'red');
      }
    }
  });
  return out;
};

/** 全部路单：{ big, bigEye, small, cockroach } */
exports.roads = (results) => {
  const big = exports.bigRoad(results);
  return {
    big,
    bigEye: exports.derived(big.columns, 1),
    small: exports.derived(big.columns, 2),
    cockroach: exports.derived(big.columns, 3),
  };
};

/** 问路：下一局开庄 / 开闲时，三条下三路各会多出什么（null 为还不出） */
exports.ask = (results) => {
  const before = exports.roads(results);
  const next = (side) => {
    const after = exports.roads([...results, side]);
    const added = (k) => (after[k].length > before[k].length ? after[k][after[k].length - 1] : null);
    return { bigEye: added('bigEye'), small: added('small'), cockroach: added('cockroach') };
  };
  return { B: next('B'), P: next('P') };
};

/** 把序列按连续相同排成列（下三路的画法），如 ['red','red','blue'] → [['red','red'],['blue']] */
exports.toColumns = (seq) => {
  const cols = [];
  for (const x of seq) {
    const col = cols[cols.length - 1];
    if (col && col[0] === x) col.push(x);
    else cols.push([x]);
  }
  return cols;
};
