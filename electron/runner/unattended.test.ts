import { describe, expect, it } from 'vitest';
import { FlowSchema, StepSchema } from '../../shared/types';
import { loopStartIndex } from './flow-runner';
import { sleepDuration } from './steps';

describe('随机延时', () => {
  it('未设上限或上限不大于下限时固定', () => {
    expect(sleepDuration({ durationMs: 1000, maxDurationMs: 0 })).toBe(1000);
    expect(sleepDuration({ durationMs: 1000, maxDurationMs: 1000 })).toBe(1000);
  });

  it('在两端之间随机（含两端）', () => {
    const step = { durationMs: 1000, maxDurationMs: 5000 };
    expect(sleepDuration(step, () => 0)).toBe(1000);
    expect(sleepDuration(step, () => 0.999_999_9)).toBe(5000);
    expect(sleepDuration(step, () => 0.5)).toBe(3000);
  });

  it('旧配置没有上限字段时按固定延时解析', () => {
    expect(StepSchema.parse({ id: 's', type: 'sleep', durationMs: 300 })).toMatchObject({ durationMs: 300, maxDurationMs: 0 });
  });
});

describe('循环起点', () => {
  const flow = (fromStepId: string) =>
    FlowSchema.parse({ id: 'f', steps: [{ id: 'a', type: 'sleep' }, { id: 'b', type: 'sleep' }, { id: 'c', type: 'sleep' }], repeat: { mode: 'forever', fromStepId } });

  it('按步骤 id 定位，未设置或已删除时从头', () => {
    expect(loopStartIndex(flow('b'))).toBe(1);
    expect(loopStartIndex(flow(''))).toBe(0);
    expect(loopStartIndex(flow('gone'))).toBe(0);
  });

  it('旧配置没有无人值守设置时默认关闭', () => {
    expect(FlowSchema.parse({ id: 'f' }).unattended).toMatchObject({ enabled: false, rules: [], maxAttempts: 3 });
  });
});
