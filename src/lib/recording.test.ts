import { describe, expect, it } from 'vitest';
import { createDefaultConfig, type AppConfig } from '../../shared/types';
import { applyRecorded, startRecording, type RecordedEvent } from './recording';

const at = (pageUrl: string, framePath: string[] = []) => ({ type: 'recorded' as const, pageUrl, framePath });
const click = (selector: string, label: string, url = 'https://shop.example.com/login'): RecordedEvent => ({ ...at(url), action: 'click', selector, label });
const input = (selector: string, label: string, value: string, secret = false): RecordedEvent => ({
  ...at('https://shop.example.com/login'),
  action: 'input',
  selector,
  label,
  value,
  secret,
});

const summary = (d: AppConfig) =>
  d.flows[0]!.steps.map((s) => {
    if (s.type === 'click') {
      const t = s.target;
      return `click ${t.kind === 'dom' ? d.domComponents.find((c) => c.id === t.componentId)?.name : 'canvas'}`;
    }
    if (s.type === 'input') return `input ${d.domComponents.find((c) => c.id === s.componentId)?.name}=${s.value}`;
    if (s.type === 'pressKey') return `key ${s.key}`;
    if (s.type === 'navigate') return `navigate ${s.url}`;
    return s.type;
  });

describe('录制生成流程', () => {
  it('登录：打开页面、点框再输入只留输入、同一个框连续输入只留最后一次、密码进加密变量、回车、点按钮', () => {
    const d = createDefaultConfig();
    d.browser.url = '{{网址}}';
    d.variables.push({ id: 'v', name: '网址', value: 'https://shop.example.com/login', kind: 'url' });
    startRecording(d, 'https://shop.example.com/login');
    applyRecorded(d, click('#user', '账号'));
    applyRecorded(d, input('#user', '账号', 'al'));
    applyRecorded(d, input('#user', '账号', 'alice'));
    applyRecorded(d, click('#pass', '密码框'));
    const r = applyRecorded(d, input('#pass', '密码框', 's3cret', true));
    applyRecorded(d, input('#pass', '密码框', 's3cret!', true));
    applyRecorded(d, { ...at('https://shop.example.com/login'), action: 'key', key: 'Enter' });
    applyRecorded(d, click('header .avatar', '我的', 'https://shop.example.com/home'));
    applyRecorded(d, click('#user', '账号'));

    expect(summary(d)).toEqual(['navigate {{网址}}', 'input 账号=alice', 'input 密码框={{密码}}', 'key Enter', 'click 我的', 'click 账号']);
    expect(r.message).not.toContain('s3cret');
    expect(d.variables.find((v) => v.name === '密码')).toMatchObject({ kind: 'secret', value: 's3cret!' });
    // 组件复用、按页面绑定
    expect(d.domComponents.map((c) => [c.name, c.selector, c.binding.pattern])).toEqual([
      ['账号', '#user', '/login'],
      ['密码框', '#pass', '/login'],
      ['我的', 'header .avatar', '/home'],
    ]);
  });

  it('不同 frame 里选择器相同的元素是两个组件；重名的组件加序号；已有步骤时不再加“打开页面”', () => {
    const d = createDefaultConfig();
    applyRecorded(d, click('button.ok', '确定'));
    startRecording(d, 'https://shop.example.com/');
    applyRecorded(d, { ...click('button.ok', '确定'), framePath: ['iframe#pay'] });
    expect(d.domComponents.map((c) => [c.name, c.framePath])).toEqual([
      ['确定', []],
      ['确定 2', ['iframe#pay']],
    ]);
    expect(summary(d)).toEqual(['click 确定', 'click 确定 2']);
  });

  it('画布：以点击点为中心建小区域，点在已有区域里复用；录不了的操作只提示', () => {
    const d = createDefaultConfig();
    const tap = (x: number, y: number): RecordedEvent => ({ ...at('https://game.example.com/'), action: 'canvasClick', selector: 'canvas#stage', label: 'canvas', point: { x, y }, size: { width: 400, height: 300 } });
    applyRecorded(d, tap(0.5, 0.5));
    applyRecorded(d, tap(0.52, 0.49));
    applyRecorded(d, tap(0.99, 0.01));
    expect(d.canvasRegions).toHaveLength(2);
    expect(d.canvasRegions[0]!.rect).toEqual({ x: 0.46, y: 0.46, w: 0.08, h: 0.08 });
    // 贴边时区域收在画布里，点击点跟着偏到真实位置
    expect(d.canvasRegions[1]!.rect.x).toBeCloseTo(0.92);
    expect(d.canvasRegions[1]!.clickPoint.x).toBeCloseTo(0.875);
    expect(d.canvasRegions[1]!.clickPoint.y).toBeCloseTo(0.125);
    expect(d.flows[0]!.steps).toHaveLength(3);

    const r = applyRecorded(d, { ...at('https://game.example.com/'), action: 'unsupported', selector: 'select', label: '地区', kind: 'select' });
    expect(r.level).toBe('warn');
    expect(d.flows[0]!.steps).toHaveLength(3);
  });

  it('下拉框连续改只留最后一次；上传步骤代替打开选择窗口的点击，不动别的点击，文件留空并提示去选', () => {
    const d = createDefaultConfig();
    const url = 'https://shop.example.com/login';
    applyRecorded(d, { ...at(url), action: 'select', selector: '#city', label: '城市', option: '北京' });
    applyRecorded(d, { ...at(url), action: 'select', selector: '#city', label: '城市', option: '上海' });
    applyRecorded(d, click('#pick', '上传头像'));
    const r = applyRecorded(d, { ...at(url), action: 'upload', selector: '#file', label: '头像', files: ['a.png'], opener: '#pick' });
    expect(r).toMatchObject({ level: 'warn', message: expect.stringContaining('a.png') });
    applyRecorded(d, click('#next', '下一步'));
    applyRecorded(d, { ...at(url), action: 'upload', selector: '#plain', label: '附件', files: ['b.png'] });
    const steps = d.flows[0]!.steps;
    expect(steps.map((s) => s.type)).toEqual(['select', 'upload', 'click', 'upload']);
    expect(steps[0]).toMatchObject({ option: '上海' });
    expect(steps[1]).toMatchObject({ files: '' });
  });
});
