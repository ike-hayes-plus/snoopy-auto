/**
 * 注入脚本 ↔ 主进程 ↔ 渲染进程 的采集/标记协议。
 *
 * 注入脚本运行在被测页面的每个 frame（含跨域 iframe）里，只处理本 frame 文档中的元素；
 * iframe 路径（framePath）与顶层网址由主进程补全。
 */
import type { RatioPoint, RatioRect, Size } from './types';

/** idle：仅显示标记；pickDom：取色器；pickCanvas：点选宿主 canvas；drawRegion：在 canvas 上画框 */
export type PickMode = 'idle' | 'pickDom' | 'pickCanvas' | 'drawRegion';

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
  | { type: 'pickCancelled' };

/** 主进程补全 iframe 路径与顶层网址后转给界面 */
export type OverlayEvent = InjectEvent & { framePath: string[]; pageUrl: string };

/** 组件就绪状态：ready 已就绪；notFound 在绑定页面但元素/画布未就绪；otherPage 不在绑定页面 */
export type ComponentStatus = 'ready' | 'notFound' | 'otherPage';

export type ComponentStatuses = Record<string, ComponentStatus>;

/** 注入脚本在 window.__snoopy 上暴露的接口 */
export interface InjectApi {
  setMode(mode: PickMode): void;
  /** 更新本 frame 的标记，返回各标记目标是否就绪（元素存在且尺寸非 0） */
  setMarkers(markers: FrameMarkers): Record<string, boolean>;
  selectorFor(el: Element): string;
}

/** 页面 → 主进程的 Playwright binding 名 */
export const EMIT_BINDING = '__snoopyEmit';
/** 注入时用于识别自身覆盖层，遮挡检测会忽略带此属性的元素 */
export const OVERLAY_ATTR = 'data-snoopy-overlay';
