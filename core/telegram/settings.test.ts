import { expect, it } from 'vitest';
import { createDefaultConfig, VariableSchema } from '../../shared/types';
import { NotifySettingsSchema } from '../../shared/notify';
import { checkNumber, editable, jump, noticeChoices, optionChoices, optionsOf, settingChoices, settingLines, toggled } from './settings';

const v = (o: object) => VariableSchema.parse({ id: 'x', ...o });
const config = {
  ...createDefaultConfig(),
  variables: [
    v({ id: 'a', name: '策略', kind: 'library', prefix: '策略·', value: '策略·乙' }),
    v({ id: 'b', name: '方式', kind: 'select', options: ['甲', '乙'], value: '甲' }),
    v({ id: 'c', name: '甲金额', kind: 'number', value: '100', showWhen: { name: '方式', value: '甲' } }),
    v({ id: 'd', name: '乙金额', kind: 'number', value: '200', showWhen: { name: '方式', value: '乙' } }),
    v({ id: 'e', name: '密码', kind: 'secret', value: 's' }),
    v({ id: 'f', name: '各填各的', kind: 'number', perAccount: true, value: '1' }),
  ],
  scripts: ['策略·甲', '策略·乙', '别的'].map((name) => ({ name, timing: 'library' })) as never,
};
const groups = editable(config, [{ label: '下注', score: false, names: ['策略', '方式', '甲金额', '乙金额', '密码', '各填各的', '没有的'] }, { label: '空的', score: true, names: ['没有的'] }]);

it('只列现在用得上、能改的；用不上的、密码、各账号分别填的不列', () => {
  expect(groups.map((g) => [g.label, g.list.map((x) => x.id)])).toEqual([['下注', ['a', 'b', 'c']]]);
  expect(settingLines(groups)).toEqual(['', '**下注**', '> 策略 **乙**', '> 方式 **甲**', '> 甲金额 **100**']);
  expect(settingChoices(groups)).toEqual([[{ label: '策略', data: 'edit:a' }, { label: '方式', data: 'edit:b' }], [{ label: '甲金额', data: 'edit:c' }]]);
});

it('选项去掉前缀，正在用的打勾；数字点现成的几个，或者自己填', () => {
  const [a, , c] = groups[0]!.list;
  expect(optionChoices(a!, optionsOf(config, a!))).toEqual([[{ label: '甲', data: 'pick:a:0' }, { label: '✓ 乙', data: 'pick:a:1' }]]);
  expect(optionChoices(c!, optionsOf(config, c!, { 甲金额: [100, 2000] }))).toEqual([[{ label: '✓ 100', data: 'pick:c:0' }, { label: '2,000', data: 'pick:c:1' }], [{ label: '自己填', data: 'fill:c' }]]);
  expect(optionChoices(c!, optionsOf(config, c!))).toEqual([[{ label: '自己填', data: 'fill:c' }]]);
});

it('数字要大于 0、在范围里；改大一倍以上提醒', () => {
  const n = v({ name: '金额', kind: 'number', value: '100', min: 10, max: 1000 });
  for (const bad of [0, 5, 2000]) expect(() => checkNumber(n, bad)).toThrow();
  expect(() => checkNumber(n, 500)).not.toThrow();
  expect([jump(n, 150), jump(n, 1000)[0]]).toEqual([[], expect.stringContaining('10 倍')]);
});

it('通知开关：点一下开或关，改间隔；定时成绩关了就不列间隔', () => {
  const s = NotifySettingsSchema.parse({});
  const labels = (x: typeof s) => noticeChoices(x).flat().map((c) => c.label);
  expect(labels(s)).toEqual(['✓ 止盈', '✓ 止损', '✓ 账号被挤', '✓ 程序故障', '✓ 定时成绩', '15 分钟', '30 分钟', '✓ 60 分钟', '120 分钟']);
  expect(labels(toggled(toggled(s, 'loss'), 'report'))).toEqual(['✓ 止盈', '✕ 止损', '✓ 账号被挤', '✓ 程序故障', '✕ 定时成绩']);
  expect(toggled(s, '30').everyMinutes).toBe(30);
  expect(toggled(s, '')).toBe(s);
});
