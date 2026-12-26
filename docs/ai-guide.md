# 让 AI 工具生成方案

中文 | [English](ai-guide.en.md)

方案就是一个 JSON 文件，可以让 Claude、ChatGPT、Cursor 这类工具照着页面写出来，再导入应用。本文给人看，也可以整篇交给 AI 当说明。

## 步骤

1. 把三样东西交给 AI：
   - 本文；
   - 格式定义 [`scheme.schema.json`](scheme.schema.json)，JSON Schema 格式，列出每个字段的类型、取值和默认值；
   - 被测页面的 HTML。在浏览器开发者工具里复制相关部分（`<body>` 或表单所在的区域）就够了；页面嵌在 iframe 里的，也要给 iframe 里的 HTML。
2. 说清楚要做什么，比如“打开登录页，用变量里的账号密码登录，等头像出现后搜索关键词，截图”。下面有可直接用的提示词。
3. 把 AI 给的 JSON 存成文件，在项目目录里检查：

   ```bash
   pnpm check-scheme 方案.json
   ```

   它会检查格式、引用的组件 / 流程 / 脚本是否存在、子流程是否循环调用、组件有没有选择器。有错误时把输出原样贴回给 AI 让它改。方案引用了本机已有的包时加 `--packs <数据目录>/packs`。退出码：0 没有错误，1 有错误，2 文件读不了或格式不符。
4. 在应用里“管理 → 导入”。方案里有脚本或页面表达式时会列出来请你确认，看一眼再导入。
5. 打开浏览器进入各个页面，看组件的标记框是否落在对的元素上，不对的在配置页展开它点“重新取色”。选择器是 AI 根据 HTML 猜的，页面实际渲染出来可能不同。先开“观察模式”跑一遍。
6. 也可以不导入，直接用命令行跑一遍：`pnpm run-scheme 方案.json --headed`。失败时把 `report/report.json` 里失败步骤的原因贴回给 AI。

## 文件结构

```json
{
  "format": "scheme",
  "version": 1,
  "name": "方案名",
  "config": { "...": "方案内容，见下文" },
  "packs": []
}
```

`config` 里没写的字段都有默认值，只写用到的即可。完整例子：[`examples/login.scheme.json`](examples/login.scheme.json)，内容是登录后搜索，带弹窗规则和子流程。

## 写方案的规则

### id 与引用

- 组件、区域、变量、流程、步骤、脚本、弹窗规则都要有 `id`，同类里唯一。用短而有意义的字符串，如 `c-login`、`f-main`、`s3`。
- 引用一律写 id，不写名称：`componentId`、`regionId`、`scriptId`、`flowId`、`fromStepId`、`restartFromStepId`、`resumeScriptId`。JSON Schema 里这些字段带 `"ref"` 标记，标明指向哪一类。
- 引用包里的条目：`包id:条目id`，如 `"flowId": "shop-login:main"`。
- `{{变量名}}` 写在网址、输入内容、文字匹配里，引用的是变量的 `name`。`{{data.xxx}}` 引用运行数据。

### 组件（domComponents）

```json
{ "id": "c-submit", "name": "登录按钮", "selector": "form button[type=\"submit\"]", "binding": { "pattern": "/login", "matchMode": "prefix" } }
```

- `selector` 是 CSS 选择器，要求在页面上只匹配一个元素。按稳定程度依次用：`id`、`name`、`data-*`、`aria-label`、`type` 等属性，再加上层级结构。不要用 `nth-child`、动态生成的类名（如 `css-1x2y3z`）和长路径。
- `binding` 是页面绑定：只在匹配的页面上找这个组件。`pattern` 以 `/` 开头只比对路径，以 `http` 开头比对完整网址，为空表示所有页面。`matchMode` 可选 `exact` / `prefix` / `contains` / `wildcard` / `regex`。
- 元素在 iframe 里：`framePath` 写从顶层往里每一层 iframe 的选择器，如 `["iframe#game"]`。
- Canvas 画面里的按钮用 `canvasRegions`（比例矩形）表示。比例坐标要在页面上框选，AI 写不准，交给人在应用里采集。

### 流程与步骤

`flows[].steps` 按顺序执行。每一步都有 `id`、`type`、`name`，可选 `timeoutMs`（默认 10000，0 为不限）、`onFailure`（`abort` / `skip` / `retry` / `pause`）、`runIf`（条件不成立就跳过本步）。

| type | 作用 | 主要字段 |
|---|---|---|
| `navigate` | 打开网址 | `url` |
| `click` | 点击 | `target: { kind: "dom", componentId }` 或 `{ kind: "canvas", regionId }` |
| `input` | 输入 | `componentId`、`value`、`clear` |
| `select` | 网页自带的下拉框选一项 | `componentId`、`option`（选项文字或值） |
| `upload` | 上传本机文件 | `componentId`（文件框或上传按钮）、`files`（一行一个路径） |
| `pressKey` | 按键 | `key`，Playwright 键名，如 `Enter`、`Escape`、`Control+A` |
| `wait` | 等条件成立 | `condition`、`pollIntervalMs` |
| `assert` | 检查条件，不成立即失败；`onFailure.policy` 设为 `skip` 时流程继续、报告里记为失败（软断言） | `condition` |
| `sleep` | 延时 | `durationMs`；`maxDurationMs` 更大时在两者之间随机 |
| `scroll` | 滚动 | `distance`（负数向上）、`containerId`（空为整页）、`until`、`maxTimes` |
| `screenshot` | 截图 | — |
| `runFlow` | 调用另一个流程 | `flowId`，最多嵌套 3 层，不能循环 |
| `injectScript` | 执行脚本库里的页面脚本 | `scriptId`、`saveAs` |
| `compute` | 运行计算脚本 | `scriptId`、`saveAs` |
| `waitData` / `clearData` | 等运行数据 / 清运行数据 | `key`、`op`、`value` |
| `readText` | 识别 Canvas 区域里的文字存入运行数据 | `regionId`、`mode`（`digits` / `eng` / `chi_sim`）、`saveAs` |
| `clickPlan` | 按计算脚本给的计划依次点击 | `key`、`path` |

流程的 `repeat` 控制循环：`{ "mode": "times", "times": 5, "intervalMs": 2000 }`，或 `"mode": "forever"` 配合 `stopWhen` 条件。

### 条件（condition / runIf / detect）

| kind | 成立的情况 | 字段 |
|---|---|---|
| `domVisible` | 组件可见 | `componentId` |
| `domText` | 组件的文字 / 值 / 属性匹配 | `componentId`、`read`（`text` 文字 / `value` 输入框的值 / `attr` 属性，配 `attr` 属性名）、`pattern`、`matchMode`（`equals` / `contains` / `regex`） |
| `domCount` | 选择器匹配到的元素个数 | `componentId`、`op`（`eq` / `gte` / `lte`）、`count` |
| `domState` | 元素状态 | `componentId`、`state`（`enabled` 可用 / `checked` 已勾选 / `editable` 可编辑 / `focused` 有焦点） |
| `urlMatch` | 网址匹配 | `binding` |
| `data` | 运行数据满足比较 | `key`、`path`、`op`、`value` |
| `script` | 页面里的表达式为真 | `expression`，如 `document.readyState === 'complete'` |
| `canvasReady` / `regionColor` | 画布就绪 / 区域颜色 | `regionId` 等 |
| `regionText` | 识别区域里的文字（OCR）后比较 | `regionId`、`mode`（`digits` / `eng` / `chi_sim`）、`pattern`、`matchMode`（默认 `contains`） |
| `regionImage` | 画面里找得到区域的图像模板 | `regionId`。模板（区域的 `template`）要在应用里截取，不要手写 |

每种条件都可加 `"negate": true` 取反。能用 `domVisible`、`domText` 表达的不要写 `script`：导入时脚本和表达式需要人确认，也更难看懂。

### 变量与账号

- 网址、账号这类会变的值放在 `variables` 里，步骤里写 `{{名称}}`。
- 密码用 `"kind": "secret"`，`value` 留空，由人在应用里填（存盘时加密）。不要把真实密码写进方案文件。
- 多套账号放在 `accounts` 里，每个账号按变量 id 覆盖取值。

### 弹窗

经常挡住页面的弹窗（Cookie 提示、广告、公告）写成 `popup.rules`：`detect` 写识别弹窗的条件，`close` 写关闭方式（点哪个组件，或按哪个键）。规则在运行中随时生效，不用写进流程。

## 提示词模板

```text
你要为一个网页自动化工具写方案文件（JSON）。说明文档、格式定义和页面 HTML 附在后面。

要做的事：<用一两句话描述，如“打开登录页登录，等首页出现后在搜索框搜索关键词并截图”>

要求：
- 严格按格式定义输出一个完整的 JSON，format 为 "scheme"，version 为 1；只输出 JSON。
- 选择器只用 HTML 里真实存在的属性，优先 id、name、data-*、aria-label，不要用 nth-child 和看起来是自动生成的类名。
- 会变的值（网址、账号、关键词）做成变量；密码做成 secret 变量，值留空。
- 能用 domVisible / domText 条件就不要写 script 表达式。
- 每一步都写 name，说明这一步在做什么。

<附：docs/ai-guide.md 全文>
<附：docs/scheme.schema.json>
<附：页面 HTML>
```

## 让 AI 修改已有方案

在应用里“管理 → 导出”（不含密码），把导出的文件和要改的地方交给 AI，改完照上面的步骤检查、导入。导入同名方案时会作为新方案加入，不会覆盖原来的。
