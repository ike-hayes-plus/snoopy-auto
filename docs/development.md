# 开发说明

实现方式见 [技术设计](design.md)。

## 命令

| 命令 | 作用 |
|---|---|
| `pnpm dev` | 开发模式启动（界面热更新） |
| `pnpm build` | 构建到 `out/` |
| `pnpm start` | 运行构建产物 |
| `pnpm typecheck` | 类型检查 |
| `pnpm test` | 单元测试（`shared/`、`electron/` 下的 `*.test.ts`） |
| `pnpm test:e2e` | 先构建，再用本机 Chrome 与 Electron 跑端到端测试（`tests/`） |

## 端到端测试

- 需要本机安装 Chrome（外部 Chrome 相关测试以无头模式运行）。
- 按文件顺序执行：应用有单实例锁，两个 Electron 实例不能同时运行。跑测试前先关掉开发模式启动的应用。
- 每个测试使用临时数据目录（`SNOOPY_DATA_DIR`），不影响 `userData/`。
- 测试页在 `tests/fixtures/`：主页面在 `127.0.0.1`，游戏页在 `localhost`（形成跨域 iframe），带倒计时 canvas、广告弹窗、登录表单与 WebSocket 回声服务。
- 界面测试的截图保存在系统临时目录（`snoopy-ui-*.png`、`snoopy-electron-*.png`）。

| 文件 | 覆盖内容 |
|---|---|
| `runner.e2e.test.ts` | 执行器：H5 / Web 完整流程、弹窗、循环、暂停、失败策略 |
| `overlay.e2e.test.ts` | 注入脚本：门禁、取色器、iframe 内点选与画框、编辑、运行锁定 |
| `scripts.e2e.test.ts` | 脚本注入：WebSocket 拦截、去重与替换、自动注入 |
| `reliability.e2e.test.ts` | 区域颜色、原生对话框、崩溃 / 卡死恢复、失败截图、运行中改配置 |
| `runtime-data.e2e.test.ts` | 运行数据：WebSocket 写入、等待更新、引用、取用删除 |
| `electron.e2e.test.ts` | 内置浏览器：H5 / Web 流程、颜色条件、对话框、崩溃恢复 |
| `ui.e2e.test.ts` | 界面：打开浏览器、运行、采集回填、脚本、运行数据、方案、关闭前保存 |
