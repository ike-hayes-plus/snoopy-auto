import { lang } from '../../shared/i18n';

export const locale = () => (lang() === 'en' ? 'en-US' : 'zh-CN');
export const time = (ms: number) => new Date(ms).toLocaleTimeString(locale(), { hour12: false });
