import { describe, expect, it } from 'vitest';
import { acceptLanguage, DIRECT, exitProblem, hasLiteralPassword, parseExitInfo, parseProxy, regionOf, resolveNetwork } from './network';
import { NetworkSettingsSchema, type Variable } from './types';

/** 选中一个代理「甲」（默认地址 http://h:1）；ipCheckUrl 是所有代理共用的 */
const net = ({ ipCheckUrl, ...patch }: Record<string, string> = {}) =>
  NetworkSettingsSchema.parse({ proxies: [{ id: 'p1', name: '甲', proxy: 'http://h:1', ...patch }], activeProxyId: 'p1', ...(ipCheckUrl === undefined ? {} : { ipCheckUrl }) });
const vars: Variable[] = [
  { id: '1', name: '代理', value: 'http://10.0.0.1:8080', kind: 'text' },
  { id: '2', name: '代理密码', value: 's3cret', kind: 'secret' },
];

describe('parseProxy', () => {
  it('规范化地址', () => {
    expect(parseProxy('HTTP://Proxy.example.com:3128/')).toEqual({ server: 'http://Proxy.example.com:3128', scheme: 'http', host: 'Proxy.example.com', port: 3128 });
    expect(parseProxy('socks5://[::1]:1080').server).toBe('socks5://[::1]:1080');
  });

  it('格式不对、端口越界、地址里带账号都报错', () => {
    expect(() => parseProxy('10.0.0.1:8080')).toThrow('代理地址格式');
    expect(() => parseProxy('http://h:70000')).toThrow('代理地址格式');
    expect(() => parseProxy('ftp://h:21')).toThrow('代理地址格式');
    expect(() => parseProxy('http://u:p@h:8080')).toThrow('不要写账号密码');
  });
});

describe('resolveNetwork', () => {
  it('默认直连、不检查；可以存多个代理，选哪个用哪个，不选为直连', () => {
    expect(resolveNetwork(NetworkSettingsSchema.parse({}), [])).toEqual({ proxy: null, checkUrl: null, expect: [], timezone: '', language: '' });
    const two = NetworkSettingsSchema.parse({ proxies: [{ id: 'a', proxy: 'http://a:1' }, { id: 'b', proxy: 'http://b:2', expectCountry: 'IN' }] });
    expect(resolveNetwork(two, [])).toBe(DIRECT);
    expect(resolveNetwork({ ...two, activeProxyId: 'b' }, [])).toMatchObject({ proxy: { server: 'http://b:2' }, expect: ['IN'] });
    expect(resolveNetwork({ ...two, activeProxyId: 'a' }, [])).toMatchObject({ proxy: { server: 'http://a:1' }, expect: [] });
  });

  it('选中的代理已被删除、代理没有地址：报错（不会悄悄改成直连），说明带上代理名称', () => {
    expect(() => resolveNetwork(NetworkSettingsSchema.parse({ activeProxyId: 'gone' }), [])).toThrow('选中的代理已被删除');
    expect(() => resolveNetwork(net({ proxy: '' }), [])).toThrow('代理「甲」：没有填代理地址');
  });

  it('代理按变量取值，开代理即检查出口', () => {
    const plan = resolveNetwork(net({ proxy: '{{代理}}', username: 'u', password: '{{代理密码}}', bypass: '*.local.test' }), vars);
    expect(plan.proxy).toMatchObject({ server: 'http://10.0.0.1:8080', username: 'u', password: 's3cret', bypass: '*.local.test' });
    expect(plan.checkUrl).toBe('https://ipinfo.io/json');
  });

  it('变量未定义报错', () => {
    expect(() => resolveNetwork(net({ proxy: '{{没有}}' }), vars)).toThrow('变量未定义：没有');
  });

  it('SOCKS 带账号密码、只有密码都报错', () => {
    expect(() => resolveNetwork(net({ proxy: 'socks5://h:1080', username: 'u' }), [])).toThrow('SOCKS 代理不支持账号密码');
    expect(() => resolveNetwork(net({ password: 'p' }), [])).toThrow('没有代理账号');
  });

  it('期望地区、时区、语言校验', () => {
    expect(resolveNetwork(net({ expectCountry: 'ph， sg' }), []).expect).toEqual(['PH', 'SG']);
    expect(() => resolveNetwork(net({ expectCountry: 'PHL' }), [])).toThrow('两位国家或地区代码');
    expect(resolveNetwork(net({ timezone: 'AUTO' }), []).timezone).toBe('auto');
    expect(() => resolveNetwork(net({ timezone: 'Mars/Base' }), [])).toThrow('时区无效');
    expect(() => resolveNetwork(net({ language: 'not a tag' }), [])).toThrow('语言无效');
    expect(resolveNetwork(net({ timezone: 'Asia/Manila', language: 'en-PH' }), [])).toMatchObject({ timezone: 'Asia/Manila', language: 'en-PH', checkUrl: 'https://ipinfo.io/json' });
  });

  it('期望地区或时区跟随出口时必须能检查；只开代理时可以不检查', () => {
    expect(() => resolveNetwork(net({ expectCountry: 'PH', ipCheckUrl: '' }), [])).toThrow('需要填写出口检查地址');
    expect(() => resolveNetwork(net({ timezone: 'auto', ipCheckUrl: '' }), [])).toThrow('需要填写出口检查地址');
    expect(resolveNetwork(net({ ipCheckUrl: '' }), []).checkUrl).toBeNull();
    expect(() => resolveNetwork(net({ expectCountry: 'PH', ipCheckUrl: 'ipinfo.io' }), [])).toThrow('http://');
  });
});

describe('hasLiteralPassword', () => {
  it('只引用变量的不算，直接写的算', () => {
    const p = (password: string) => ({ id: 'p', name: '', proxy: '', username: '', password, bypass: '', expectCountry: '', timezone: '', language: '' });
    expect(['', '  ', '{{代理密码}}', ' {{a}}{{b}} '].map((x) => hasLiteralPassword(p(x)))).toEqual([false, false, false, false]);
    expect(['p@ss', 'x{{代理密码}}', '{{a}} b'].map((x) => hasLiteralPassword(p(x)))).toEqual([true, true, true]);
  });
});

describe('parseExitInfo', () => {
  it('兼容常见查 IP 服务的字段', () => {
    expect(parseExitInfo({ ip: '1.2.3.4', country: 'PH', timezone: 'Asia/Manila', city: 'Manila' })).toEqual({ ip: '1.2.3.4', country: 'PH', timezone: 'Asia/Manila' });
    expect(parseExitInfo({ query: '1.2.3.4', country: 'Philippines', countryCode: 'PH', timezone: 'Asia/Manila' }).country).toBe('PH');
    expect(parseExitInfo({ ip: '1.2.3.4', country_code: 'sg', time_zone: { id: 'Asia/Singapore' } })).toEqual({ ip: '1.2.3.4', country: 'SG', timezone: 'Asia/Singapore' });
    expect(parseExitInfo({ ip: '1.2.3.4', timezone: 'nope' })).toEqual({ ip: '1.2.3.4', country: '', timezone: '' });
  });

  it('没有 IP 或不是对象时报错', () => {
    expect(() => parseExitInfo({ country: 'PH' })).toThrow('没有 IP');
    expect(() => parseExitInfo('1.2.3.4')).toThrow('不是 JSON 对象');
  });
});

describe('exitProblem / regionOf', () => {
  const plan = resolveNetwork(net({ expectCountry: 'PH', timezone: 'auto', language: 'en-PH' }), []);

  it('地区不符、跟随出口却没有时区都算问题', () => {
    expect(exitProblem(plan, { ip: '1.2.3.4', country: 'PH', timezone: 'Asia/Manila' })).toBe('');
    expect(exitProblem(plan, { ip: '1.2.3.4', country: 'CN', timezone: 'Asia/Shanghai' })).toContain('不是期望的 PH');
    expect(exitProblem(plan, { ip: '1.2.3.4', country: 'PH', timezone: '' })).toContain('没有返回时区');
  });

  it('时区跟随出口，语言按设置', () => {
    expect(regionOf(plan, { ip: '1.2.3.4', country: 'PH', timezone: 'Asia/Manila' })).toEqual({ timezone: 'Asia/Manila', locale: 'en-PH' });
    expect(regionOf(DIRECT, null)).toEqual({ timezone: undefined, locale: undefined });
  });

  it('Accept-Language 补上基础语言', () => {
    expect(acceptLanguage('en-PH')).toBe('en-PH,en');
    expect(acceptLanguage('zh-Hant-TW')).toBe('zh-Hant-TW,zh');
    expect(acceptLanguage('en')).toBe('en');
  });
});
