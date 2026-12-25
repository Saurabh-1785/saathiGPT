// The numbers of the metrics page (section 10.7), kept in memory until the console's version changes, so
// an open page does not keep the database awake (rule 9). A rate, time or cost over nothing is null.
import { addDays } from '../clock.ts';
import type { Db } from '../db/client.ts';
import * as q from '../db/queries.ts';
import { currentVersion } from '../live.ts';

// Whole Indian days, both included.
export type MetricsAsked = { from: string; to: string; brand: string | null; sources: string[] | null };
export type MetricsDeps = { db: Db; goLiveAt: Date; messagePriceInr: number };

const MAX_KEPT = 50;
const indianMidnight = (day: string) => new Date(`${day}T00:00:00+05:30`);
const number = (v: string | number | null) => (v === null ? null : Number(v));
const pct = (part: number, whole: number) => (whole === 0 ? null : Math.round((1000 * part) / whole) / 10);

export function createMetrics(d: MetricsDeps) {
  const kept = new Map<string, ReturnType<typeof read>>();
  let keptFor = 0;

  async function read(a: MetricsAsked) {
    const f = { from: indianMidnight(a.from), to: indianMidnight(addDays(a.to, 1)), brand: a.brand, sources: a.sources };
    const [m, splits] = await Promise.all([q.metrics(d.db, f, d.goLiveAt, d.messagePriceInr), q.metricsSplits(d.db, f)]);
    const split = (what: 'outcome' | 'write', name: string) => splits.find((s) => s.what === what && s.name === name)?.n ?? 0;
    const contacted = Number(m.contacted);
    const rescued = Number(m.booked);
    const share = (n: string | number) => pct(Number(n), contacted);
    const llmTotal = Number(m.llm_cost_inr);
    return {
      from: a.from, to: a.to, go_live_at: d.goLiveAt,
      contacted,
      replied: Number(m.replied), replied_pct: share(m.replied),
      resolved: Number(m.resolved), resolved_pct: share(m.resolved),
      rescued, rescued_pct: number(m.rescued_pct),
      rescued_or_fixed: Number(m.fixed), rescued_or_fixed_pct: number(m.rescued_or_fixed_pct),
      median_minutes_to_resolve: number(m.median_minutes_to_resolve),
      within_30: { ndrs: Number(m.fresh_ndrs), in_time: Number(m.fresh_within_30), pct: number(m.within_30_pct) },
      needs_human: Number(m.needs_human), needs_human_pct: share(m.needs_human),
      opted_out: Number(m.opted_out), opted_out_pct: share(m.opted_out),
      by_outcome: { reattempt: rescued, address_updated: split('outcome', 'address_updated'), prepaid: split('outcome', 'prepaid'), rto: Number(m.rto) },
      write_health: { response: split('write', 'response'), retry: split('write', 'retry'), readback: split('write', 'readback'), human: split('write', 'human') },
      messages_sent: Number(m.messages_sent), message_price_inr: d.messagePriceInr,
      cost_inr: {
        llm_total: llmTotal,
        per_rescued_llm: rescued === 0 ? null : Math.round((100 * llmTotal) / rescued) / 100,
        per_rescued_estimated_live: number(m.est_live_cost_per_rescued),
      },
    };
  }

  return (a: MetricsAsked) => {
    const version = currentVersion();
    if (version !== keptFor || kept.size >= MAX_KEPT) kept.clear();
    keptFor = version;
    const key = JSON.stringify([a.from, a.to, a.brand, a.sources && [...new Set(a.sources)].sort()]);
    let answer = kept.get(key);
    if (!answer) {
      answer = read(a);
      kept.set(key, answer);
      // A failed read is asked again next time.
      answer.catch(() => kept.get(key) === answer && kept.delete(key));
    }
    return answer;
  };
}
