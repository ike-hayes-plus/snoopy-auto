import { lang } from '../../shared/i18n';

export const locale = () => (lang() === 'en' ? 'en-US' : 'zh-CN');
export const time = (ms: number) => new Date(ms).toLocaleTimeString(locale(), { hour12: false });
/** 几点几分；不是 since 那天的（默认今天）带上日期 */
export const clock = (ms: number, since = Date.now()) => {
  const d = new Date(ms);
  const same = d.toDateString() === new Date(since).toDateString();
  return d.toLocaleString(locale(), { ...(same ? {} : { month: '2-digit', day: '2-digit' }), hour: '2-digit', minute: '2-digit', hour12: false });
};
