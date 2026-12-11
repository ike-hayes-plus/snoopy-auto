# 开发说明

实现方式见 [技术设计](design.md)。

## 命令

| 命令 | 作用 |
|---|---|
| `pnpm dev` | 开发模式启动（界面热更新） |
| `pnpm build` | 构建到 `out/` |
| `pnpm start` | 运行构建产物 |
| `pnpm typecheck` | 类型检查 |
| `pnpm test` | 单元测试（`shared/`、`electron/`、`src/` 下的 `*.test.ts`） |
| `pnpm check-scheme <文件>` | 检查方案文件（格式、引用、子流程调用、缺选择器），不打开浏览器；入口 `core/cli.ts`，用 Node 运行 `out/main/cli.js` |
| `pnpm run-scheme <文件> [选项]` | 不开界面运行一个流程并写出报告（`core/scheme-run.ts`），选项见 README「命令行运行」或不带参数运行查看 |
| `pnpm schema` | 改了 `shared/types.ts` 后重新生成 `docs/scheme.schema.json`（单元测试会核对它与 schema 一致） |
| `pnpm test:e2e` | 先构建，再用本机 Chrome 与 Electron 跑快的端到端测试（约 2 分钟） |
| `pnpm test:e2e:full` | 跑全部端到端测试（约 5 分钟）；快慢分组见 `vitest.config.ts` |
| `pnpm dist:win` / `pnpm dist:mac` | 构建并用 electron-builder 打安装包到 `release/<版本号>/`（用法见 [README](../README.md#打包安装包)） |

## 打包说明

- 配置在 `electron-builder.cjs`（应用 ID、产品名从 `package.json` 取）。只打入 `out/` 与运行时依赖（`dependencies`），开发依赖不进安装包。
- `build/` 目录放的是构建插件，所以打包资源目录改为 `resources/`。
- 应用图标：源文件 `resources/icon.svg`，导出为 `resources/icon.png`（1024×1024，透明背景）。electron-builder 据此生成 macOS 的 icns 与 Windows 的 ico。修改 SVG 后需重新导出 PNG。
- macOS 未购买开发者证书，只做 ad-hoc 签名（Apple 芯片要求至少有签名才能运行），并关闭 hardened runtime（ad-hoc 签名下开启可能无法启动）。正式分发需要 Apple Developer 证书并配置签名与公证。
- Windows 未签名；有代码签名证书后通过环境变量 `CSC_LINK` / `CSC_KEY_PASSWORD` 提供即可。证书文件已在 `.gitignore` 中排除。
- Electron fuses：
  - 已关闭：作为 Node 运行（`ELECTRON_RUN_AS_NODE`）、`NODE_OPTIONS` 环境变量、`--inspect` 调试参数。
  - 已开启：只从 asar 加载代码、asar 完整性校验。
  - Cookie 加密暂未开启：ad-hoc 签名每次打包都不同，开启后每个新版本都会弹钥匙串授权，并丢失登录状态。有正式证书后再开启。
  - 因为禁用了 `--inspect`，Playwright 的 `_electron.launch` 无法驱动安装包；要测试安装包，需要直接启动程序，再用 `chromium.connectOverCDP` 连接它输出的 `DevTools listening on ws://…` 地址。

## CI 与发布

- **CI**（`.github/workflows/ci.yml`）：在 macOS 与 Windows 上运行类型检查、单元测试和端到端测试。推送 main 只跑快的端到端测试；PR、每天夜间（北京时间 2 点）和手动触发跑全部。
- **发布**（`.github/workflows/release.yml`）：推送 `v*` 标签后，在 macOS 与 Windows 上先跑全部端到端测试再打包，上传到同名的草稿 Release；两个平台都成功后写上更新内容（上个版本以来的提交标题）并自动发布，再删掉比它旧的草稿（只删 Release，标签保留）。

### 自动更新

`electron/updater.ts`（与 Electron 无关的部分在 `update-core.ts`）。发布后用户的应用就能检查到，不用另外操作。

- **Mac**：读 Release 上的 `latest-mac.yml`，下载本机芯片的 zip，校验 sha512、解压后检查版本号和签名完整，然后在应用退出时由脚本替换 `.app`（先改名留旧版，换失败就改回去）。不用 Electron 自带的 Squirrel.Mac，因为它要求 Apple 开发者证书签名；应用自己下载的文件不带隔离标记，换上去打开不会再弹“无法验证开发者”。应用要在可写的位置（如「应用程序」文件夹），从 dmg 里或 App Translocation 下直接运行时不能更新。
- **Windows 安装版**：electron-updater 读 `latest.yml` 下载安装包，退出时静默安装。**免安装版**只提示有新版本、打开下载页。
- 开发版（未打包）不检查。测试时用环境变量 `<前缀>_UPDATE_URL` 指定版本信息的地址、`<前缀>_UPDATE_APP` 指定要替换的应用（前缀见下文「品牌与改名」，现在是 `SNOOPY`）。
- 每台电脑第一次装带自动更新的版本（0.2.2 及以后）仍要手动下载安装。

### 发布新版本

1. 修改 `package.json` 的 `version`，如 `0.2.0`，然后提交。
2. 打标签并推送（标签必须与版本号一致，否则工作流会失败）：

   ```bash
   git tag v0.2.0
   git push origin main v0.2.0
   ```

3. 等 Release 工作流完成即发布完毕，README 的下载链接（`releases/latest/download/…`）自动指向这个版本。任一平台打包失败时停在草稿、不发布：修好后删掉远程标签再重新推送同名标签即可（已上传的同名安装包会被覆盖）。

## 端到端测试

- 需要本机安装 Chrome（外部 Chrome 相关测试以无头模式运行）。
- **快慢分组**（`vitest.config.ts` 的 `SLOW_E2E`）：启动整个 Electron 应用的、拟人输入、无人值守恢复、代理这几个文件归慢组，其余是快组。新加的测试一个文件超过 15 秒左右就放进慢组。
- 按文件顺序执行：应用有单实例锁，两个 Electron 实例不能同时运行。跑测试前先关掉开发模式启动的应用。
- 每个测试使用临时数据目录（`<前缀>_DATA_DIR`，见 `tests/helpers/app-env.ts`），不影响 `userData/`。
- 测试页在 `tests/fixtures/`：主页面在 `127.0.0.1`，游戏页在 `localhost`（形成跨域 iframe），带倒计时 canvas、广告弹窗、登录表单与 WebSocket 回声服务。
- 界面测试的截图保存在系统临时目录（`ui-*.png`、`electron-*.png`）。

## 中英双语

- 面向用户的文字就地写成 `t('中文', 'English')`（`shared/i18n.ts`），不用集中的词条表。
- `t()` 只能在运行时调用：模块顶层的文字表写成函数，zod 的报错文字写成 `{ error: () => t(…) }`。语言没定就调用会抛错，英文界面的端到端测试会在启动时暴露。
- 在页面、Worker、计算脚本隔离窗口里运行的代码用不了 `t()`：由主进程翻译好传进去，或传结构化的结果（如命中测试的 `outside`、录制的 `kind`），不要传中文再按文字匹配。
- 测试固定用中文：进程内由 `tests/setup-lang.ts` 设定，启动的应用和命令行经 `tests/helpers/app-env.ts` 的环境变量。英文另有端到端用例检查界面、命令行输出和报告里没有中文。
- 数据集记录上的来源字段 `_来源方案` 是存进数据的字段名，不随语言变。

## 品牌与改名

对外的名字都从 `package.json` 取（`shared/brand.ts` 汇总，打包配置 `electron-builder.cjs` 也读它）：

| 字段 | 用在哪里 |
|---|---|
| `name` | 安装包与 `.app` 文件名、数据目录 `~/.<name>`、Electron 的应用数据目录（内置浏览器的登录状态）、临时目录前缀、JUnit 报告名 |
| `repository` | 自动更新与“查看更新内容”的 GitHub 发布页 |
| `brand.displayName` | 窗口标题 |
| `brand.appId` | 系统识别应用用的 ID |
| `brand.envPrefix` | 环境变量前缀：`<前缀>_DATA_DIR`、`<前缀>_LANG` 等 |

改名时改这几个字段，再把 `README.md`、`NOTICE` 里的名字和下载链接替换掉。数据目录与应用 ID 都会变，系统会把它当成另一个应用：旧数据要手动搬到新目录。

与品牌无关、改名时不变：用户脚本的接口对象 `auto`、方案文件格式 `scheme`（`.scheme.json`）、注入页面的标识（`__pageBridge` 等）与内置浏览器的分区名（`persist:scheme-…`）。

| 文件 | 覆盖内容 |
|---|---|
| `runner.e2e.test.ts` | 执行器：H5 / Web 完整流程、弹窗、断言条件、循环、暂停、失败策略与步骤结果 |
| `cli.e2e.test.ts` | 命令行 run：退出码、报告、数据驱动、变量覆盖、用法错误 |
| `overlay.e2e.test.ts` | 注入脚本：门禁、取色器、iframe 内点选与画框、编辑、运行锁定 |
| `scripts.e2e.test.ts` | 脚本注入：WebSocket 拦截、去重与替换、自动注入 |
| `reliability.e2e.test.ts` | 区域颜色、原生对话框、崩溃 / 卡死恢复、失败截图、运行中改配置 |
| `runtime-data.e2e.test.ts` | 运行数据：WebSocket 写入、等待更新、引用、取用删除 |
| `electron.e2e.test.ts` | 内置浏览器：H5 / Web 流程、颜色条件、对话框、崩溃恢复 |
| `ui.e2e.test.ts` | 界面：打开浏览器、运行、采集回填、脚本、运行数据、方案、关闭前保存 |
