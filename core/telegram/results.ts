/** 消息里的成绩：按看板声明的 report 算。 */
import { reportOf } from '../../shared/dashboard';
import { t } from '../../shared/i18n';
import { scoreLines, scoreRangeLabel, type ScoreRange } from '../../shared/notify';
import { getPath } from '../../shared/data-match';
import { accountNow, type TelegramHost } from './host';

/** 下了这么久还没结果的不再当成等开奖 */
const OPEN_BET_MS = 3 * 60_000;

interface Span {
  label: string;
  since: number;
  until?: number;
}

export class Results {
  constructor(private readonly host: TelegramHost) {}

  span(range: ScoreRange): Span {
    const now = new Date();
    const midnight = (daysAgo: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
    const label = scoreRangeLabel(range);
    if (range === 'yesterday') return { label, since: midnight(1), until: midnight(0) };
    if (range === 'board') {
      const since = this.host.boardSince();
      const from = new Date(since).toTimeString().slice(0, 5);
      return { label: label + t(`（${from} 起）`, ` (since ${from})`), since };
    }
    return { label, since: range === '7d' ? now.getTime() - 7 * 86_400_000 : midnight(0) };
  }

  /** 没有声明 report 的看板返回 null。余额只有当前账号的读得到，别的账号不列 */
  lines(spans: Span[], account = accountNow(this.host)): string[] | null {
    const found = reportOf(this.host.composition().packs);
    if (!found) return null;
    const { spec, report: { split, balance } } = found;
    return scoreLines(
      spec,
      spans.map(({ label, ...span }) => ({ label, stats: this.host.stats(spec, { split, ...span, account }) })),
      account === accountNow(this.host) ? { value: balance && getPath(this.host.data(balance.data), balance.field) } : undefined,
    );
  }

  /** 今天的，minutes 不为空时另加最近这些分钟的 */
  recent(minutes?: number): string[] | null {
    return this.lines([this.span('today'), ...(minutes ? [{ label: t(`近 ${minutes} 分钟`, `Last ${minutes} min`), since: Date.now() - minutes * 60_000 }] : [])]);
  }

  /** 今天和累计：改上限、换账号之前给看的 */
  overall(account?: string): string[] {
    return this.lines([this.span('today'), { label: t('累计', 'All time'), since: 0 }], account) ?? [];
  }

  /** 当前账号刚下的注还有没开奖的 */
  undecided(): boolean {
    const found = reportOf(this.host.composition().packs);
    return !!found?.spec.time && this.host.stats(found.spec, { split: found.report.split, since: Date.now() - OPEN_BET_MS, account: accountNow(this.host) }).unsettled > 0;
  }
}
