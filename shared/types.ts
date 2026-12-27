/**
 * 全局共享类型。
 *
 * 用 zod 定义：同一份定义既是 TS 类型，也是磁盘配置 / IPC 数据的运行时校验，
 * 并负责补齐缺省字段（旧配置文件缺字段时 parse 即补全）。
 * 嵌套对象的缺省用 `.prefault({})`，这样内部字段的 default 仍会生效。
 */
import { DashboardSchema } from './dashboard';
import { ResearchSchema } from './research';
import semver from 'semver';
import { z } from 'zod';
import { DATA_OPS } from './data-match';
import { lang, t } from './i18n';

// 校验错误信息跟随界面语言（主进程与界面都会加载本模块）；到出错时才取语言
const zodZh = z.locales.zhCN();
const zodEn = z.locales.en();
z.config({ localeError: (issue) => (lang() === 'en' ? zodEn : zodZh).localeError(issue) });

export const CONFIG_VERSION = 1;

const id = z.string().min(1);

/** 引用字段指向的实体种类；step 指同一流程里的步骤 */
export const REF_KINDS = ['component', 'region', 'script', 'flow', 'step'] as const;
export type RefKind = (typeof REF_KINDS)[number];
/** schema 上的标记：引用字段（ref）、iframe 路径（frame）。合成包时据此遍历改写，见 shared/schema-walk */
export interface FieldMeta {
  ref?: RefKind;
  frame?: true;
}
/** 对其它实体的引用；允许为空（界面上“未选择”），执行时报错 */
const ref = (kind: RefKind) => z.string().meta({ ref: kind } satisfies FieldMeta).default('');
/** 比例值，0~1 */
const ratio = z.number().min(0).max(1);
const ms = (def: number) => z.number().int().min(0).default(def);
/**
 * iframe 路径：从顶层页面往里，每一层 <iframe> 的选择器（在其父文档中解析）。
 * 空数组表示元素就在顶层页面。包里的条目合成时在前面加上方案为该包设的入口框架。
 */
const framePath = z
  .array(z.string().min(1))
  .meta({ frame: true } satisfies FieldMeta)
  .default([]);

// ───────────────────────── 通用 ─────────────────────────

export const MatchModeSchema = z.enum(['exact', 'prefix', 'contains', 'wildcard', 'regex']);
export type MatchMode = z.infer<typeof MatchModeSchema>;

/**
 * 页面绑定。pattern 可含 {{变量}}；为空表示不限页面。
 * 以 `/` 开头只匹配路径，以 `http(s)://` 开头匹配完整网址（详见 url-matcher）。
 * framePath：按哪一层框架的网址判断，空为顶层页面（包里的绑定合成时填上入口框架）。
 */
export const UrlBindingSchema = z.object({
  pattern: z.string().default(''),
  matchMode: MatchModeSchema.default('exact'),
  ignoreQuery: z.boolean().default(true),
  framePath,
});
export type UrlBinding = z.infer<typeof UrlBindingSchema>;

/** 比例矩形：相对宿主 canvas CSS 显示框，x/y/w/h 都在 0~1 */
export const RatioRectSchema = z
  .object({ x: ratio, y: ratio, w: ratio.gt(0), h: ratio.gt(0) })
  .refine((r) => r.x + r.w <= 1 + 1e-6 && r.y + r.h <= 1 + 1e-6, {
    error: () => t('区域超出画布范围', 'Region extends beyond the canvas'),
  });
export type RatioRect = z.infer<typeof RatioRectSchema>;

export const RatioPointSchema = z.object({ x: ratio, y: ratio });
export type RatioPoint = z.infer<typeof RatioPointSchema>;

export const SizeSchema = z.object({ width: z.number().positive(), height: z.number().positive() });
export type Size = z.infer<typeof SizeSchema>;

// ───────────────────────── 变量 ─────────────────────────

export const VariableSchema = z.object({
  id,
  /**
   * 引用名：{{name}}。编辑中允许为空或不合规（不阻塞自动保存），
   * 这样的变量只是无法引用，由界面提示（见 variableNameIssue）。
   */
  name: z.string().trim().default(''),
  value: z.string().default(''),
  /**
   * url 类变量会出现在“从配置网址选择”下拉中；secret 界面掩码、加密存盘（见 core/secrets.ts）；
   * number：数字输入（min / max）；select：从 options 中选，multiple 时可选几个（值用逗号连起来，也可以填不在选项里的）；library：从名称以 prefix 开头的库中选。
   * 值一律是字符串，脚本自己转换
   */
  kind: z.enum(['text', 'url', 'secret', 'number', 'select', 'library']).default('text'),
  min: z.number().optional(),
  max: z.number().optional(),
  /** number：同时按另一个变量（如本金）的百分比显示和填写，两边联动；存的始终是数值 */
  percentOf: z.string().optional(),
  options: z.array(z.string()).optional(),
  multiple: z.boolean().optional(),
  prefix: z.string().optional(),
  /** 只在另一个变量是这个值时才用得上：面板上其他时候不显示（值留着） */
  showWhen: z.object({ name: z.string(), value: z.string() }).optional(),
  /** 说明（包声明的变量在界面上显示） */
  description: z.string().optional(),
  /** 每个账号各填各的（如账号、密码）：只在账号里填，不在变量列表里显示。没有时为旧方案，读入时按名称判断一次（见 accounts.ts） */
  perAccount: z.boolean().optional(),
});
export type Variable = z.infer<typeof VariableSchema>;

/**
 * 账号：一组变量值（按变量 id，非空才覆盖），用于同一方案下换着用多套账号密码。每次只用一个。
 * 每个账号的登录状态独立保存；流程中的 {{变量}} 按当前账号取值。
 */
export const AccountSchema = z.object({
  id,
  /** 备注名；空的显示它的账号（见 accountLabel） */
  name: z.string().default(''),
  /** 参与自动换号 */
  enabled: z.boolean().default(true),
  values: z.record(z.string(), z.string()).default({}),
  /** 登录状态沿用方案原来的那份：从没有账号的方案转来的第一个账号 */
  schemeLogin: z.boolean().optional(),
});
export type Account = z.infer<typeof AccountSchema>;

// ───────────────────────── 组件 ─────────────────────────

export const DomComponentSchema = z.object({
  id,
  name: z.string().default(''),
  framePath,
  selector: z.string().default(''),
  binding: UrlBindingSchema.prefault({}),
});
export type DomComponent = z.infer<typeof DomComponentSchema>;

export const CanvasRegionSchema = z.object({
  id,
  name: z.string().default(''),
  color: z.string().default('#22c55e'),
  showMarker: z.boolean().default(true),
  /** 宿主 canvas 选择器，可手填或页面点选回填 */
  framePath,
  canvasSelector: z.string().default('canvas'),
  binding: UrlBindingSchema.prefault({}),
  rect: RatioRectSchema,
  /** 区域内的点击点（相对区域），默认中心 */
  clickPoint: RatioPointSchema.default({ x: 0.5, y: 0.5 }),
  /** 采集时 canvas 的 CSS 显示尺寸，用于宽高比偏移告警 */
  captureSize: SizeSchema.optional(),
  /**
   * 图像模板：截取时区域里的画面。设了之后，点击此区域时先在搜索范围里找这张图、点在找到的位置；
   * 条件“画面里有区域的图像”判断能不能找到。在应用里截取，不手写
   */
  template: z
    .object({
      /** PNG（base64），按 CSS 像素保存 */
      png: z.string().max(2_000_000),
      /** 截取时 canvas 的 CSS 宽度：画布显示尺寸变了按比例缩放模板 */
      canvasWidth: z.number().positive(),
      /** near：区域及四周各一个区域大小的范围；canvas：整个画布 */
      search: z.enum(['near', 'canvas']).default('near'),
      /** 相似度达到多少算找到（0.5–1） */
      threshold: z.number().min(0.5).max(1).default(0.85),
    })
    .optional(),
});
export type CanvasRegion = z.infer<typeof CanvasRegionSchema>;

/** 可被点击的目标：DOM 组件或 Canvas 区域 */
export const TargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dom'), componentId: ref('component') }),
  z.object({ kind: z.literal('canvas'), regionId: ref('region') }),
]);
export type Target = z.infer<typeof TargetSchema>;

// ───────────────────────── 条件 ─────────────────────────

const negate = z.boolean().default(false);

/** 文字识别方式：digits 只认数字与 .,:-+%/，eng 英文与数字，chi_sim 中文（含英文数字） */
export const OcrModeSchema = z.enum(['digits', 'eng', 'chi_sim']);
export type OcrMode = z.infer<typeof OcrModeSchema>;

/** 运行数据匹配：数据名、字段路径（点分，可空）、比较方式、比较值（可含 {{变量}} / {{data.xxx}}） */
const dataMatch = {
  key: z.string().default(''),
  path: z.string().default(''),
  op: z.enum(DATA_OPS).default('exists'),
  value: z.string().default(''),
};

/** 用于条件等待、断言、循环停止条件、弹窗识别 */
export const ConditionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('domVisible'), componentId: ref('component'), negate }),
  /** 元素的文字（text）、输入框 / 下拉框的值（value）或某个属性（attr）与 pattern 比较 */
  z.object({
    kind: z.literal('domText'),
    componentId: ref('component'),
    read: z.enum(['text', 'value', 'attr']).default('text'),
    /** read = attr 时的属性名，如 href、class、aria-expanded */
    attr: z.string().default(''),
    /** 可含 {{变量}} */
    pattern: z.string(),
    matchMode: z.enum(['equals', 'contains', 'regex']).default('equals'),
    negate,
  }),
  /** 选择器匹配到的元素个数（列表有几项、错误提示有没有） */
  z.object({
    kind: z.literal('domCount'),
    componentId: ref('component'),
    op: z.enum(['eq', 'gte', 'lte']).default('eq'),
    count: z.number().int().min(0).default(1),
    negate,
  }),
  /** 元素状态：可用（没有 disabled）、已勾选、可编辑、有焦点 */
  z.object({
    kind: z.literal('domState'),
    componentId: ref('component'),
    state: z.enum(['enabled', 'checked', 'editable', 'focused']).default('enabled'),
    negate,
  }),
  z.object({ kind: z.literal('urlMatch'), binding: UrlBindingSchema, negate }),
  /** 区域所属 canvas 已挂载且尺寸非 0 */
  z.object({ kind: z.literal('canvasReady'), regionId: ref('region'), negate }),
  /** 画面里找得到区域的图像模板 */
  z.object({ kind: z.literal('regionImage'), regionId: ref('region'), negate }),
  /** 识别区域里的文字（OCR）与 pattern 比较 */
  z.object({
    kind: z.literal('regionText'),
    regionId: ref('region'),
    mode: OcrModeSchema.default('digits'),
    /** 可含 {{变量}} */
    pattern: z.string().default(''),
    matchMode: z.enum(['equals', 'contains', 'regex']).default('contains'),
    negate,
  }),
  /** 区域截图中与 color 接近（各通道差 ≤ tolerance）的像素占比 ≥ minRatio，例如按钮由灰变亮 */
  z.object({
    kind: z.literal('regionColor'),
    regionId: ref('region'),
    color: z.string().regex(/^(#[0-9a-fA-F]{6})?$/).default(''),
    tolerance: z.number().int().min(0).max(255).default(40),
    minRatio: z.number().min(0.01).max(1).default(0.5),
    negate,
  }),
  /** 运行数据满足比较（数据不存在或已失效时不成立） */
  z.object({ kind: z.literal('data'), ...dataMatch, negate }),
  /** 页面（或指定 iframe）内表达式为真，例如 window.game?.state === 'ready'；可用 data 读取运行数据 */
  z.object({ kind: z.literal('script'), expression: z.string().default(''), framePath, negate }),
]);
export type Condition = z.infer<typeof ConditionSchema>;

// ───────────────────────── 步骤 ─────────────────────────

export const FailurePolicySchema = z.object({
  /**
   * retry：重试 retries 次，仍失败则中止；
   * pause：暂停流程并通知，人工在页面上处理后点「继续」从本步重新执行（再失败则再次暂停）
   */
  policy: z.enum(['abort', 'skip', 'retry', 'pause']).default('abort'),
  retries: z.number().int().min(1).default(2),
  retryIntervalMs: ms(1000),
});
export type FailurePolicy = z.infer<typeof FailurePolicySchema>;

export const PopupOverrideSchema = z.enum(['inherit', 'on', 'off']);
export type PopupOverride = z.infer<typeof PopupOverrideSchema>;

const stepBase = {
  id,
  name: z.string().default(''),
  enabled: z.boolean().default(true),
  /** 步骤级覆盖全局“遮挡自动关弹窗”开关 */
  autoClosePopup: PopupOverrideSchema.default('inherit'),
  /** 超时；0 = 不限时（与 Playwright 约定一致） */
  timeoutMs: ms(10_000),
  onFailure: FailurePolicySchema.prefault({}),
  /** 执行条件：设置时步骤开始前检查，不成立则跳过本步骤 */
  runIf: ConditionSchema.optional(),
  /** 受观察模式控制：观察模式开启时只记日志、不执行（用于真实下单、提交等关键操作） */
  observed: z.boolean().default(false),
  /**
   * 每个键只执行一次（如 {{data.round.id}}）：本次运行中同一键已成功执行过则跳过，
   * 防止失效恢复、重跑后对同一局重复操作。空 = 不限制
   */
  onceKey: z.string().default(''),
};

export const StepSchema = z.discriminatedUnion('type', [
  z.object({ ...stepBase, type: z.literal('navigate'), url: z.string() }),
  z.object({ ...stepBase, type: z.literal('click'), target: TargetSchema }),
  z.object({
    ...stepBase,
    type: z.literal('input'),
    componentId: ref('component'),
    value: z.string().default(''),
    clear: z.boolean().default(true),
  }),
  /** 网页自带的下拉框（select）选一项：option 先按选项文字、再按值匹配 */
  z.object({ ...stepBase, type: z.literal('select'), componentId: ref('component'), option: z.string().default('') }),
  /** 上传本机文件：files 一行一个路径；组件是文件框（可以是隐藏的）或点了会打开选择文件窗口的按钮 */
  z.object({ ...stepBase, type: z.literal('upload'), componentId: ref('component'), files: z.string().default('') }),
  z.object({ ...stepBase, type: z.literal('wait'), condition: ConditionSchema, pollIntervalMs: ms(300) }),
  z.object({ ...stepBase, type: z.literal('assert'), condition: ConditionSchema }),
  /** 延时；maxDurationMs 大于 durationMs 时在两者之间随机 */
  z.object({ ...stepBase, type: z.literal('sleep'), durationMs: ms(1000), maxDurationMs: ms(0) }),
  /**
   * 滚动页面（containerId 为空）或某个可滚动的 DOM 组件，每次 distance 像素（负数向上）。
   * 设置 until 时滚动直到条件成立，最多 maxTimes 次；否则只滚动一次。
   * framePath：不指定容器时滚动的框架（包里的流程合成时为入口框架，界面不编辑）
   */
  z.object({
    ...stepBase,
    type: z.literal('scroll'),
    containerId: ref('component'),
    framePath,
    distance: z.number().int().default(600),
    until: ConditionSchema.optional(),
    maxTimes: z.number().int().min(1).default(20),
    intervalMs: ms(300),
  }),
  /** Playwright 键名，如 Enter / Escape / Control+A */
  z.object({ ...stepBase, type: z.literal('pressKey'), key: z.string().default('') }),
  z.object({ ...stepBase, type: z.literal('screenshot') }),
  /** 应用脚本库中的脚本 */
  /** saveAs：“立即执行”脚本的返回值存入该运行数据 */
  z.object({ ...stepBase, type: z.literal('injectScript'), scriptId: ref('script'), saveAs: z.string().default('') }),
  /** 等待数据在本步骤开始后被写入且满足比较；consume：匹配后删除该数据（一局只处理一次） */
  z.object({ ...stepBase, type: z.literal('waitData'), ...dataMatch, consume: z.boolean().default(false) }),
  /** key 为空时清空全部运行数据 */
  z.object({ ...stepBase, type: z.literal('clearData'), key: z.string().default('') }),
  /** 识别 Canvas 区域里的文字（OCR）存入运行数据 saveAs；digits 方式能解析成数字时存数字 */
  z.object({ ...stepBase, type: z.literal('readText'), regionId: ref('region'), mode: OcrModeSchema.default('digits'), saveAs: z.string().default('') }),
  /**
   * 运行计算脚本（隔离环境，不在被测页面里）：可读运行数据、数据集，用 lib() 引用库脚本；
   * 返回值存入运行数据 saveAs。约定返回 decide({ plan, reason }) / skip(reason) 时可交给“执行点击计划”
   */
  z.object({ ...stepBase, type: z.literal('compute'), scriptId: ref('script'), saveAs: z.string().default('') }),
  /**
   * 执行点击计划：读取运行数据 key（path 为其中的字段，默认 plan），依次点击 [{ click: 组件名, times?, delayMs?, when?, unless? }]（when：这个 DOM 组件可见时才点，否则等到超时失败；unless：已经可见就跳过这一项）；
   * 数据为 { act: false } 或计划为空时不点击。先校验整份计划再开始点击，避免点到一半才发现名称写错
   */
  z.object({ ...stepBase, type: z.literal('clickPlan'), key: z.string().default('decision'), path: z.string().default('plan'), intervalMs: ms(300) }),
  /**
   * 调用子流程（方案自己的或包里的）：子流程跑完它自己设定的轮次后本步骤完成；子流程无限循环时一直执行到停止或恢复。
   * 不受超时与卡死检测约束（子流程的每一步各自受检测）。最多嵌套 MAX_FLOW_DEPTH 层，不能循环调用
   */
  z.object({ ...stepBase, type: z.literal('runFlow'), flowId: ref('flow') }),
]);
export type Step = z.infer<typeof StepSchema>;
export type StepType = Step['type'];

// ───────────────────────── 流程 ─────────────────────────

export const RepeatPolicySchema = z.object({
  mode: z.enum(['once', 'times', 'forever']).default('once'),
  /** mode = times 时生效 */
  times: z.number().int().min(1).default(1),
  /** 两轮之间的间隔 */
  intervalMs: ms(0),
  /** 每轮开始前检查，满足即停止循环 */
  stopWhen: ConditionSchema.optional(),
  /** 循环起点：第一轮执行全部步骤，之后各轮从这一步开始（前面的登录、进入页面等只执行一次）；空 = 每轮从头 */
  fromStepId: ref('step'),
});
export type RepeatPolicy = z.infer<typeof RepeatPolicySchema>;

/** 失效规则的恢复动作：重新执行、换下一个账号、中止 */
export const RECOVERY_ACTIONS = ['restart', 'nextAccount', 'abort'] as const;

/**
 * 失效规则：条件成立视为失效，从 restartFromStepId（空 = 第一步）重新执行。
 * action = human（等人工处理，如滑块验证码）：在任意步骤都检测（不限于循环起点之后）；命中即中断当前步骤、暂停并通知，
 * 条件不再成立（或点「继续」）后从被中断的步骤接着执行；等待超过 humanWaitMs（0 = 一直等）按 onHumanTimeout 处理。
 */
export const RecoveryRuleSchema = z.object({
  id,
  name: z.string().default(''),
  enabled: z.boolean().default(true),
  condition: ConditionSchema,
  restartFromStepId: ref('step'),
  /**
   * 恢复动作：restart 从起点步骤重新执行；nextAccount 把当前账号标记为用尽、换下一个账号后从起点执行（需开启“允许自动换号”）；
   * human 等人工处理；escalate 交给上层：子流程就此结束，调用它的步骤按失败处理（最外层流程里等同中止）
   */
  action: z.enum(['restart', 'nextAccount', 'human', 'escalate']).default('restart'),
  humanWaitMs: ms(10 * 60_000),
  /** 等人工处理时一并显示的原因：运行数据的「键.路径」，如 订单状态.原因；空为不显示 */
  reasonData: z.string().default(''),
  /** 点「继续」时先运行的计算脚本，用来清掉让条件成立的状态（否则条件还成立，马上又会暂停）；空为不运行 */
  resumeScriptId: ref('script'),
  onHumanTimeout: z.enum(RECOVERY_ACTIONS).default('abort'),
});
export type RecoveryRule = z.infer<typeof RecoveryRuleSchema>;

/**
 * 无人值守：
 * - 失效规则只在执行到循环起点及之后的步骤时检测（起点之前通常是登录，本身就处于“未登录”状态；“等人工处理”的规则除外），
 *   步骤执行期间在后台每 checkIntervalMs 检测一次，命中即中断当前步骤并恢复；
 * - 第 n 次连续恢复前等待 retryDelayMs × 3^(n-1)（最长 30 分钟），超过 maxAttempts 次则中止运行；
 *   完整跑完一轮即视为恢复成功，计数清零；
 * - idleAlertMs > 0 时，一轮持续超过该时长仍未结束则告警一次（附带 idleAlertDataKey 的运行数据）。
 */
export const UnattendedSchema = z.object({
  enabled: z.boolean().default(false),
  rules: z.array(RecoveryRuleSchema).default([]),
  checkIntervalMs: z.number().int().min(200).default(2000),
  maxAttempts: z.number().int().min(1).default(3),
  retryDelayMs: ms(10_000),
  idleAlertMs: ms(0),
  idleAlertDataKey: z.string().default(''),
  /** 允许失效规则自动换号；默认关闭，关闭时“换号”规则按重新执行处理 */
  autoSwitchAccount: z.boolean().default(false),
});
export type Unattended = z.infer<typeof UnattendedSchema>;

export const FlowSchema = z.object({
  id,
  name: z.string().default(''),
  steps: z.array(StepSchema).default([]),
  repeat: RepeatPolicySchema.prefault({}),
  unattended: UnattendedSchema.prefault({}),
});
export type Flow = z.infer<typeof FlowSchema>;

// ───────────────────────── 弹窗关闭 ─────────────────────────

export const CloseActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('click'), target: TargetSchema }),
  z.object({ kind: z.literal('key'), key: z.string().default('') }),
]);
export type CloseAction = z.infer<typeof CloseActionSchema>;

/** 识别到 detect 即执行 close（总开关开启且步骤未覆盖为关时） */
export const PopupRuleSchema = z.object({
  id,
  name: z.string().default(''),
  enabled: z.boolean().default(true),
  detect: ConditionSchema,
  close: CloseActionSchema,
});
export type PopupRule = z.infer<typeof PopupRuleSchema>;

/** 原生对话框（alert / confirm / prompt）处理方式 */
export const NativeDialogSchema = z.object({
  /** accept：点确定；dismiss：点取消；fail：取消并让当前步骤失败 */
  policy: z.enum(['accept', 'dismiss', 'fail']).default('accept'),
  /** prompt 输入框点确定时填入的内容 */
  promptText: z.string().default(''),
});
export type NativeDialogSettings = z.infer<typeof NativeDialogSchema>;

// ───────────────────────── 脚本 ─────────────────────────

/**
 * 用户脚本。代码中可用 auto.log / warn / error 输出到执行日志。
 * - beforeLoad：页面加载前注入（之后每次打开/刷新页面都先于页面代码执行），可拦截 WebSocket、fetch 等；
 *   注入时也会在当前页面执行一次。
 * - now：在当前页面立即执行一次，可 await，return 的值写入日志。
 */
export const UserScriptSchema = z.object({
  id,
  name: z.string().default(''),
  code: z.string().default(''),
  /**
   * beforeLoad / now：注入被测页面；library：库，供其他计算脚本用 lib(名称) 引用；
   * compute：计算脚本，在隔离环境中执行：由“运行计算脚本”步骤运行，或按 onData 自动运行
   */
  timing: z.enum(['beforeLoad', 'now', 'library', 'compute']).default('beforeLoad'),
  /** top：仅顶层页面；all：包括所有 iframe */
  scope: z.enum(['top', 'all']).default('top'),
  /** 立即执行的脚本在哪一层框架里执行（包里的脚本合成时为入口框架，界面不编辑） */
  framePath,
  /** 打开浏览器时自动注入（仅 beforeLoad） */
  autoInject: z.boolean().default(false),
  /** 自动运行（仅 compute）：运行数据的路径，逗号分隔，如 order.id,order.status；任何一个的值有变化就运行，不需要流程在运行 */
  onData: z.string().default(''),
});
export type UserScript = z.infer<typeof UserScriptSchema>;

// ───────────────────────── 总配置 ─────────────────────────

/**
 * 代理：地址、账号密码，以及与它的出口对应的期望地区、时区与语言，都直接存在代理里（不引用变量）；导出方案不含密码时去掉 password。
 * - 代理连不上时页面打不开，不会改用直连。开代理时 WebRTC 只走代理，不暴露本机 IP；
 * - 打开浏览器后先访问出口检查地址（返回 JSON：IP、国家、时区），结果写入运行数据 network；检查失败或地区不符时浏览器不打开；
 * - timezone：空为跟随系统，auto 为跟随出口 IP，或 IANA 名称（如 Asia/Manila）；
 *   language：空为跟随系统，或语言标签（如 en-PH），同时决定 navigator.language 与 Accept-Language。
 */
export const ProxyProfileSchema = z.object({
  id,
  name: z.string().default(''),
  /** http://主机:端口、https://…、socks5://主机:端口 */
  proxy: z.string().default(''),
  username: z.string().default(''),
  password: z.string().default(''),
  /** 不走代理的地址，逗号分隔（如 *.example.com）；本机地址总是直连 */
  bypass: z.string().default(''),
  /** 期望的出口国家或地区代码（如 PH），逗号分隔可填多个；空为不限 */
  expectCountry: z.string().default(''),
  timezone: z.string().default(''),
  language: z.string().default(''),
});
export type ProxyProfile = z.infer<typeof ProxyProfileSchema>;

/**
 * 网络：可以存多个代理，选一个使用或直连（直连不检查出口，时区与语言跟随系统）。切换后下次打开浏览器时生效。
 */
export const NetworkSettingsSchema = z.object({
  proxies: z.array(ProxyProfileSchema).default([]),
  /** 当前使用的代理 id；空为直连 */
  activeProxyId: z.string().default(''),
  ipCheckUrl: z.string().default('https://ipinfo.io/json'),
});
export type NetworkSettings = z.infer<typeof NetworkSettingsSchema>;

/** 出口检查的结果写入此运行数据：{ ok, proxy, ip?, country?, timezone?, error?, at } */
export const NETWORK_DATA_KEY = 'network';

export const BrowserSettingsSchema = z.object({
  /** builtin：Playwright 自带 Chromium；chrome：本机已安装的 Chrome */
  kind: z.enum(['builtin', 'chrome']).default('builtin'),
  pageMode: z.enum(['h5', 'web']).default('h5'),
  viewport: z
    .object({ width: z.number().int().positive(), height: z.number().int().positive() })
    .default({ width: 390, height: 844 }),
  /** 自适应：内置浏览器的视口随画面区域大小变化（外部 Chrome 仍按 viewport） */
  responsive: z.boolean().default(false),
  /** 内置浏览器 H5 竖屏：页面高度跟着窗口走、不缩小（最高到 viewport 的高度）；关掉时按完整机型高度，放不下就缩小 */
  fitHeight: z.boolean().default(true),
  /** 可含 {{变量}} */
  url: z.string().default(''),
  network: NetworkSettingsSchema.prefault({}),
  /** 反检测：隐藏 navigator.webdriver、报固定显卡、Canvas / Audio 读数加噪声（按账号固定）；默认开，改了要重开浏览器 */
  antiDetect: z.boolean().default(true),
});
export type BrowserSettings = z.infer<typeof BrowserSettingsSchema>;

/** 会话保持的结果写入此运行数据：{ ok, status?, url?, error?, at }，可在失效规则中引用 */
export const KEEP_ALIVE_DATA_KEY = 'keepAlive';

/**
 * 会话保持：浏览器打开期间每 intervalMs 执行一次，与流程是否运行无关。
 * - request：在当前页面中带 Cookie 请求 url（可含 {{变量}}，相对地址按当前页解析）；非 2xx 为失败，
 *   failOnRedirect 时被重定向也算失败（常见于会话过期跳转登录页）；
 * - script：执行脚本库中的脚本（按“立即执行”），抛错或返回 false 为失败。
 */
export const KeepAliveSchema = z.object({
  enabled: z.boolean().default(false),
  intervalMs: z.number().int().min(10_000).default(600_000),
  action: z.enum(['request', 'script']).default('request'),
  url: z.string().default(''),
  scriptId: ref('script'),
  failOnRedirect: z.boolean().default(true),
});
export type KeepAlive = z.infer<typeof KeepAliveSchema>;

export const AppConfigSchema = z.object({
  version: z.literal(CONFIG_VERSION).default(CONFIG_VERSION),
  browser: BrowserSettingsSchema.prefault({}),
  /** 标记框显示总开关（仍受门禁约束） */
  showMarkers: z.boolean().default(true),
  popup: z
    .object({
      /** 遮挡自动关弹窗总开关 */
      autoClose: z.boolean().default(true),
      rules: z.array(PopupRuleSchema).default([]),
    })
    .prefault({}),
  variables: z.array(VariableSchema).default([]),
  domComponents: z.array(DomComponentSchema).default([]),
  canvasRegions: z.array(CanvasRegionSchema).default([]),
  dialogs: NativeDialogSchema.prefault({}),
  flows: z.array(FlowSchema).default([]),
  scripts: z.array(UserScriptSchema).default([]),
  keepAlive: KeepAliveSchema.prefault({}),
  accounts: z.array(AccountSchema).default([]),
  /** 界面上选中的账号（打开浏览器、启动应用时使用）；运行中自动换号不改它 */
  activeAccountId: z.string().optional(),
  /** 运行中止、失效恢复、空闲告警时发系统通知 */
  notifications: z.boolean().default(true),
  /** 观察模式：勾选了“受观察模式控制”的步骤只记日志、不执行；运行中切换立即生效 */
  observeMode: z.boolean().default(false),
  activeFlowId: z.string().optional(),
  /** 引用的包（见 shared/packs）：framePath 为入口框架，包里的定位与页面绑定都以这一层为基准 */
  packs: z.array(z.object({ id: z.string(), framePath: z.array(z.string().min(1)).default([]) })).default([]),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;
export type PackRef = AppConfig['packs'][number];

// ───────────────────────── 包 ─────────────────────────

/** 包 id：小写字母、数字、横线（会拼进条目 id 前缀与目录名） */
export const PACK_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** 运行页的几部分：状态、成绩在左列；参数、高级（不常用，默认收起）在右列 */
export const PANEL_AREAS = ['status', 'params', 'result', 'advanced'] as const;
export type PanelArea = (typeof PANEL_AREAS)[number];

/**
 * 操作面板：只组合工具已有的东西。按名称引用变量、运行数据、数据集（找不到时显示“未找到”）；
 * runScript 是脚本 id，照常加包前缀。开始 / 停止作用于方案当前选中的流程
 */
export const PanelSchema = z.object({
  title: z.string().default(''),
  /** 看板：成绩里显示今天的概况，点开看全部 */
  dashboard: DashboardSchema.optional(),
  sections: z
    .array(
      z.object({
        title: z.string().default(''),
        /** 放在运行页的哪一部分；不写按内容定（见 shared/panel.ts） */
        area: z.enum(PANEL_AREAS).optional(),
        /** 标题右边的一句话：text 里的 {字段路径} 换成运行数据的值，用“ · ”隔开的几段里缺值的那段不显示；没有这个数据时显示 empty */
        summary: z.object({ data: z.string(), text: z.string(), empty: z.string().default('') }).optional(),
        /** 变量名：按变量类型显示控件，改的是方案里的变量值 */
        controls: z.array(z.string()).default([]),
        /**
         * 一个“选库”变量的名称：显示所选的库的参数，即名称以“库名去掉该变量的前缀，再加 ·”开头的变量
         * （如“模式”选了「模式·快速」，显示「快速·超时」等）
         */
        paramsOf: z.string().default(''),
        /** 写了就可以点标题收起、展开：true 默认收起（不常用的设置和数据），false 默认展开；不写一直展开 */
        collapsed: z.boolean().optional(),
        /** 运行数据的字段，实时刷新；fields 为字段路径（点分），空为整个值 */
        readouts: z
          .array(
            z.object({
              label: z.string().default(''),
              data: z.string(),
              fields: z.array(z.string()).default([]),
              /** 大字显示，用于要一眼看清的数 */
              big: z.boolean().default(false),
              /** 名称在上、值在下，按宽度排成多列，用于很多个短值 */
              grid: z.boolean().default(false),
              /** 很短的值：名称和值连着写，连着的几个排成一行；label 为名称 */
              tile: z.boolean().default(false),
              /** tile 的数是输赢：正的带加号标绿，负的标红 */
              signed: z.boolean().default(false),
              /** 只显示值，不带字段名；连着的几个（没有名称和条件的）排成一行 */
              bare: z.boolean().default(false),
              /** 这个字段为真才显示（如“暂停”） */
              when: z.string().default(''),
            }),
          )
          .default([]),
        /** 数据集统计：value 为数值字段（合计、平均、累计曲线），filter / groupBy 同统计页 */
        stats: z
          .object({
            dataset: z.string(),
            value: z.string().default(''),
            /** 数值字段在面板上的名称（默认为字段名） */
            label: z.string().default(''),
            groupBy: z.string().default(''),
            filter: z.object({ field: z.string(), value: z.string() }).optional(),
            chart: z.boolean().default(false),
          })
          .optional(),
      }),
    )
    .default([]),
  actions: z
    .array(
      z.object({
        label: z.string(),
        runScript: ref('script').optional(),
        setVariable: z.object({ name: z.string(), value: z.string() }).optional(),
      }),
    )
    .default([]),
});
export type Panel = z.infer<typeof PanelSchema>;
export type PanelSection = Panel['sections'][number];
export type PanelReadout = PanelSection['readouts'][number];

/**
 * 包：一组可被多个方案引用的脚本、组件、弹窗规则、变量声明、流程。内容沿用方案的 schema。
 * 条目 id 在包内唯一；合成到方案时加前缀「包id:」。包内不带前缀的引用指本包条目，带前缀的指其他包（须列在 requires 里）
 */
export const PackSchema = z.object({
  id: z.string().regex(PACK_ID, { error: () => t('包 id 只能含小写字母、数字和横线', 'Pack id may contain only lowercase letters, digits and hyphens') }),
  name: z.string().default(''),
  description: z.string().default(''),
  /** 版本号（语义化版本，如 1.2.0）：别的包在 requires 里按它限定范围 */
  version: z.string().refine((v) => semver.valid(v) === v, { error: () => t('版本号要写成 1.2.0 这样', 'Version must look like 1.2.0') }).default('0.0.0'),
  /** 需要的包：包 id → 版本范围（如 "^1.2.0"，"*" 为不限） */
  requires: z
    .record(
      z.string().regex(PACK_ID, { error: () => t('包 id 只能含小写字母、数字和横线', 'Pack id may contain only lowercase letters, digits and hyphens') }),
      z.string().refine((r) => semver.validRange(r) !== null, { error: () => t('版本范围写法不对，如 ^1.2.0、>=1.0.0、*', 'Invalid version range; use e.g. ^1.2.0, >=1.0.0 or *') }),
    )
    .default({}),
  variables: z.array(VariableSchema).default([]),
  scripts: z.array(UserScriptSchema).default([]),
  domComponents: z.array(DomComponentSchema).default([]),
  canvasRegions: z.array(CanvasRegionSchema).default([]),
  popupRules: z.array(PopupRuleSchema).default([]),
  flows: z.array(FlowSchema).default([]),
  /** 归本包所有的数据集名：引用本包的方案写进同一份数据 */
  datasets: z.array(z.string()).default([]),
  panel: PanelSchema.optional(),
  /** 分析模式：收集哪些数据、怎么评分（见 shared/research） */
  research: ResearchSchema.optional(),
  /** 术语：显示在「更多 → 术语解释」里；group 为分组标题 */
  glossary: z.array(z.object({ term: z.string().min(1), text: z.string().min(1), group: z.string().default('') })).default([]),
});
export type Pack = z.infer<typeof PackSchema>;

/** 界面与合成用的包：内容 + 修订号（每次内容变化递增，判断缓存用）；source 为从 git 安装时的仓库地址 */
export interface PackInfo {
  pack: Pack;
  revision: number;
  source?: string;
  /** 从 git 安装的：仓库里还没装上的新提交的标题（新的在前）；没有新提交或还没检查时没有 */
  updates?: string[];
}

export function createDefaultConfig(): AppConfig {
  return AppConfigSchema.parse({});
}
