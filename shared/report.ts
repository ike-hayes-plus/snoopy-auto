/**
 * 运行报告的数据：执行器每一步结束时给出 StepResult（core/runner/flow-runner 的 onStep），
 * core/report 收集成 RunReport 并写出 JSON / HTML / JUnit XML。
 */
import type { LogEntry } from './ipc';
import type { StepType } from './types';

/**
 * done 完成；failed 失败（continued：失败策略为“跳过”，流程接着往下走，常用作软断言）；
 * skipped 没有执行（停用、执行条件不成立、每键一次已执行过）；interrupted 被失效恢复、页面崩溃打断
 */
export type StepOutcome = 'done' | 'failed' | 'skipped' | 'interrupted';

export interface StepResult {
  flowId: string;
  flow: string;
  /** 0 为启动的流程，子流程逐层加 1 */
  depth: number;
  /** 第几轮，从 1 开始 */
  round: number;
  /** 流程里的第几步，从 0 开始 */
  index: number;
  stepId: string;
  type: StepType;
  /** 显示用的名称：步骤名或步骤描述 */
  label: string;
  outcome: StepOutcome;
  continued?: boolean;
  reason?: string;
  startedAt: number;
  durationMs: number;
  /** 执行次数（重试时大于 1） */
  attempts: number;
  /** 失败截图的绝对路径 */
  screenshot?: string;
}

/** passed：跑完且没有失败的步骤；failed：中止，或有失败但继续的步骤；stopped：被手动停止 */
export type ReportStatus = 'passed' | 'failed' | 'stopped';

export interface RunReport {
  scheme: string;
  flowId: string;
  flow: string;
  startedAt: number;
  endedAt: number;
  status: ReportStatus;
  /** 中止原因 */
  error?: string;
  steps: StepResult[];
  /** 步骤太多（长时间循环）时只保留最近的，这是丢掉的条数 */
  omitted?: number;
  /** 运行期间的警告与错误日志 */
  logs: LogEntry[];
  /** 数据驱动时这一次用的数据行（列名 → 值） */
  row?: Record<string, string>;
}
