/**
 * 注入脚本 ↔ 主进程 ↔ 渲染进程 的采集/标记协议。
 *
 * 注入脚本运行在被测页面的每个 frame（含跨域 iframe）里，只处理本 frame 文档中的元素；
 * iframe 路径（framePath）与顶层网址由主进程补全。
 */
import type { RatioPoint, RatioRect, Size } from './types';

/**
 * idle：仅显示标记；pickDom：取色器；pickCanvas：点选宿主 canvas；drawRegion：在 canvas 上画框；
 * record：录制（页面照常响应，记下真实操作，见 inject-script/recorder）
 */
export type PickMode = 'idle' | 'pickDom' | 'pickCanvas' | 'drawRegion' | 'record';

/** 录下的一个操作；selector 在本 frame 文档内唯一，label 用来给组件起名 */
export type RecordedAction =
  | { action: 'click'; selector: string; label: string }
  | { action: 'canvasClick'; selector: string; label: string; point: RatioPoint; size: Size }
  | { action: 'input'; selector: string; label: string; value: string; secret: boolean }
  | { action: 'key'; key: 'Enter' | 'Escape' }
  | { action: 'select'; selector: string; label: string; option: string }
  /** 网页只给得出文件名。opener：打开选择文件窗口的那次点击的元素（直接点文件框时没有），由上传步骤代替那次点击 */
  | { action: 'upload'; selector: string; label: string; files: string[]; opener?: string }
  /** 录不了的操作：多选列表，或某种类型输入框的输入（inputType 如 range），界面提示用户手动补上 */
  | { action: 'unsupported'; selector: string; label: string; kind: 'select' | 'input'; inputType?: string };

export interface RegionMarker {
  id: string;
  label: string;
  color: string;
  canvasSelector: string;
  rect: RatioRect;
  clickPoint: RatioPoint;
  /** 门禁：总开关 + 单条开关都开启，且主进程已确认处于绑定页面 */
  visible: boolean;
  /** 可拖动 / 八向缩放 */
  editable: boolean;
}

export interface DomMarker {
  id: string;
  label: string;
  selector: string;
  visible: boolean;
}

export interface FrameMarkers {
  regions: RegionMarker[];
  doms: DomMarker[];
}

/** 注入脚本发出的事件 */
export type InjectEvent =
  | { type: 'domPicked'; selector: string; text: string }
  | { type: 'canvasPicked'; selector: string; size: Size }
  | { type: 'regionDrawn'; selector: string; rect: RatioRect; size: Size }
  | { type: 'regionEdited'; id: string; rect: RatioRect; size: Size }
  | { type: 'pickCancelled' }
  | ({ type: 'recorded' } & RecordedAction);

/** 主进程补全 iframe 路径与顶层网址后转给界面 */
export type OverlayEvent = InjectEvent & { framePath: string[]; pageUrl: string };

/** 组件就绪状态：ready 已就绪；notFound 在绑定页面但元素/画布未就绪；otherPage 不在绑定页面 */
export type ComponentStatus = 'ready' | 'notFound' | 'otherPage';

export type ComponentStatuses = Record<string, ComponentStatus>;

/** 短暂高亮：在某个标记的位置显示文字，停留后渐隐 */
export interface FlashMark {
  id: string;
  text: string;
  color: string;
}

/** 注入脚本的接口，记在页面通道 kit 的 store.overlay 上 */
export interface InjectApi {
  /** drawHint：画框模式下画布上的提示文字（注入脚本里用不了 t()，由主进程按当前语言传入） */
  setMode(mode: PickMode, drawHint?: string): void;
  /** 更新本 frame 的标记，返回各标记目标是否就绪（元素存在且尺寸非 0） */
  setMarkers(markers: FrameMarkers): Record<string, boolean>;
  /** 高亮本 frame 里的这些标记（不管标记平时显不显示），ms 为总时长；替换上一次的高亮。没有位置的不画。dismissible：点击页面就立即消失 */
  flash(marks: FlashMark[], ms: number, dismissible: boolean): void;
  selectorFor(el: Element): string;
}

/** 注入时用于识别自身覆盖层，遮挡检测会忽略带此属性的元素 */
export const OVERLAY_ATTR = 'data-page-overlay';
