/** 面板里的运行数据：短值排成一行、多列、大字或一行一个，实时刷新 */
import { t } from '../../../shared/i18n';
import { groupReadouts, readField, rowOf, showValue } from '../../../shared/panel';
import type { PanelReadout } from '../../../shared/types';
import { useStore } from '../../store';
import { cx } from '../ui';

/** 按名称取运行数据的字段；没有这个数据时返回 null */
export function useRuntimeField() {
  const { runtimeData } = useStore();
  return (data: string) => {
    const entry = runtimeData.find((d) => d.key === data);
    return entry ? (field: string) => readField(entry.preview, field) : null;
  };
}

/** 正数绿、负数红；其他不上色 */
const tone = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^[+-]\d/.test(v) ? parseFloat(v) : 0;
  return n > 0 ? 'text-green-400' : n < 0 ? 'text-red-400' : 'text-slate-100';
};

function TileRow({ list }: { list: PanelReadout[] }) {
  const read = useRuntimeField();
  const shown = list.filter((r) => !r.when || read(r.data)?.(r.when));
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1">
      {shown.map((r) => {
        const value = read(r.data)?.(r.fields[0] ?? '');
        return (
          <span key={r.label} className="flex items-baseline gap-1.5 whitespace-nowrap">
            <span className="text-[12px] text-slate-400">{r.label}</span>
            <span className={cx('text-[14px] font-semibold tabular-nums', value === undefined ? 'text-slate-600' : r.signed ? tone(value) : 'text-slate-100')}>
              {typeof value === 'number' ? `${r.signed && value > 0 ? '+' : ''}${value.toLocaleString('en-US')}` : showValue(value)}
            </span>
          </span>
        );
      })}
    </div>
  );
}

/** 只有值的几项排成一行，放不下的折行；都没有值时只写一个“—” */
function BareRow({ list }: { list: PanelReadout[] }) {
  const read = useRuntimeField();
  const parts = list.flatMap((r) => {
    const get = read(r.data);
    return (r.fields.length ? r.fields : ['']).map((f) => ({ big: r.big, value: get?.(f) }));
  });
  const shown = parts.filter((p) => p.value !== undefined && p.value !== '');
  if (!shown.length) return <div className="text-[12px] text-slate-600">—</div>;
  return (
    <div className="flex items-baseline gap-2.5">
      {shown.map((p, i) => (
        <span key={i} className={p.big ? 'max-w-[60%] shrink-0 text-[16px] font-semibold text-slate-100 tabular-nums' : 'min-w-0 text-[12px] break-words text-slate-400'}>
          {showValue(p.value)}
        </span>
      ))}
    </div>
  );
}

function Rows({ readout: r }: { readout: PanelReadout }) {
  const get = useRuntimeField()(r.data);
  if (r.when && !get?.(r.when)) return null;
  const fields = r.fields.length ? r.fields : [''];
  return (
    <div className="space-y-0.5 text-[12px]">
      {r.label && <div className="text-slate-500">{r.label}</div>}
      <div className={r.grid ? 'grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))] gap-x-3 gap-y-2 pt-1' : 'space-y-0.5'}>
        {fields.map((f) => (
          <div key={f} className={r.grid ? 'min-w-0' : cx('flex gap-2', r.big && 'items-baseline')}>
            {!r.bare && <span className={cx('truncate font-mono text-slate-500', r.grid ? 'block' : 'w-24 shrink-0')}>{f || r.data}</span>}
            <span className={cx('min-w-0 break-all', !get ? 'text-slate-600' : r.bare && !r.big ? 'text-slate-400' : 'text-slate-200', r.big && 'text-[19px] font-semibold tabular-nums')}>
              {get ? showValue(get(f)) : r.bare ? '—' : t('未找到', 'Not found')}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Readouts({ list }: { list: PanelReadout[] }) {
  return groupReadouts(list).map((g, i) => {
    const [r] = g as [PanelReadout];
    const row = rowOf(r);
    return row === 'tile' ? <TileRow key={i} list={g} /> : row === 'bare' ? <BareRow key={i} list={g} /> : <Rows key={i} readout={r} />;
  });
}
