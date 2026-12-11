/**
 * 界面与输出的语言：中文、英文。文字就地写成 t('中文', 'English')，不用集中的词条表（只有两种语言，
 * 两种写法挨着便于对照，删代码时文字一起删掉）。
 *
 * t() 只能在运行时调用（函数、组件里），不能在模块顶层或导入时就求值的常量里：语言在启动后才确定
 * （主进程看环境变量、设置、系统语言；界面向主进程要；命令行看环境变量）。没确定就调用会抛错，提早暴露这类写法。
 * zod schema 的报错文字用 { error: () => t(…) } 的写法，到校验时才求值。
 */
export type Lang = 'zh' | 'en';

let current: Lang | undefined;

export function setLang(l: Lang): void {
  current = l;
}

export function lang(): Lang {
  if (!current) throw new Error('i18n: language not set yet (t() must not run at module top level)');
  return current;
}

export function t(zh: string, en: string): string {
  return lang() === 'en' ? en : zh;
}

/** 设置或环境变量里的值：只认 zh、en */
export function parseLang(v: unknown): Lang | undefined {
  return v === 'zh' || v === 'en' ? v : undefined;
}

/** 系统语言（如 zh-CN、en-US、zh_CN.UTF-8）→ 界面语言：中文系统用中文，其余用英文 */
export function langOf(locale: string | undefined): Lang {
  return locale?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}
