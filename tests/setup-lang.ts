// 测试按中文断言输出：进程内运行的代码用中文（启动的应用、命令行另由环境变量指定，见 helpers/app-env.ts）
import { setLang } from '../shared/i18n';

setLang('zh');
