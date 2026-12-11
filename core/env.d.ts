declare module 'virtual:inject-script' {
  /** 打包后的注入脚本（无导出的 ES 代码，由主进程包进函数执行；见 build/inject-plugin.ts） */
  const code: string;
  export default code;
}
