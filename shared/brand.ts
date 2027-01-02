/**
 * 品牌：产品名、应用 ID、仓库等对外的名字都从 package.json 取（name、repository、brand），改名只改那里。
 * 打包配置（electron-builder.cjs）同样从 package.json 读。
 *
 * 与品牌无关、改名时不变的：用户脚本接口 auto、方案文件格式 scheme（.scheme.json）、注入页面的标识。
 */
import { brand, name, repository } from '../package.json';

/** 包名：命令行、数据目录、安装包文件名、临时目录前缀 */
export const APP_NAME = name;
/** 窗口标题等给人看的名字 */
export const DISPLAY_NAME = brand.displayName;
export const APP_ID = brand.appId;
/** GitHub 仓库（owner/name） */
export const REPO = repository.replace(/^github:/, '');
export const RELEASES_URL = `https://github.com/${REPO}/releases`;
/** 打包后的数据目录（在用户主目录下） */
export const DATA_DIR_NAME = `.${name}`;

/** 环境变量名：DATA_DIR 指定数据目录；UPDATE_URL / UPDATE_APP 供自动更新测试用，TELEGRAM_URL 为 Telegram 接口的地址（测试用） */
export function envVar(key: 'DATA_DIR' | 'UPDATE_URL' | 'UPDATE_APP' | 'TELEGRAM_URL' | 'LANG'): string {
  return `${brand.envPrefix}_${key}`;
}
