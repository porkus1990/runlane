import type { RunUsage } from '@werkbank/shared';
export type Observation = {
  card_id: string;
  run_id: string;
  attempt: number;
  kind: string;
  labels: string[];
  executor: string;
  model: string | null;
  created: string;
  start: string | null;
  end: string | null;
  status: string;
  usage: RunUsage | null;
  settlement?: string | null;
  settledMicros?: number | null;
  acceptedAt: string | null;
};
function seconds(a: string, b: string) {
  return Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000));
}

export function modelReport(rows: Observation[]) {
  const groups = new Map<string, Observation[]>();
  for (const o of rows) {
    const list = groups.get(o.card_id) ?? [];
    list.push(o);
    groups.set(o.card_id, list);
  }
  const entries = [];
  for (const attempts of groups.values()) {
    const last = attempts.at(-1)!;
    // A re-opened card is not an accepted outcome just because an older revision passed.
    if (!last.end || attempts.some((a) => !a.end)) continue;
    const accepted =
      !!last.acceptedAt && last.acceptedAt >= last.end && last.status === 'succeeded';
    const mixed = attempts.some((o) => o.executor !== last.executor || o.model !== last.model);
    const known = attempts.flatMap((a) => {
      if (a.settlement) {
        return ['final', 'void'].includes(a.settlement) && a.settledMicros != null
          ? [a.settledMicros]
          : [];
      }
      return a.usage?.cost_usd === undefined ? [] : [Math.round(a.usage.cost_usd * 1e6)];
    });
    const cost = known.reduce((sum, value) => sum + value, 0);
    entries.push({
      card_id: last.card_id,
      run_ids: attempts.map((o) => o.run_id),
      attempts: attempts.length,
      model: mixed ? null : last.model,
      executor: mixed ? null : last.executor,
      kind: last.kind,
      risk: last.labels.some((label) => /^(security|sicherheit|high-risk)$/i.test(label))
        ? 'high'
        : 'normal',
      complete: known.length === attempts.length,
      cost_micros: cost,
      accepted,
      first: accepted && attempts.length === 1 && last.attempt === 1,
      failures: attempts.filter((o) => o.status === 'failed' || o.status === 'timed_out').length,
      wait_s: attempts.reduce((total, a) => total + (a.start ? seconds(a.created, a.start) : 0), 0),
      runtime_s: attempts.reduce(
        (total, a) => total + (a.start && a.end ? seconds(a.start, a.end) : 0),
        0,
      ),
    });
  }
  const grouped = new Map<string, typeof entries>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.kind, entry.risk, entry.executor, entry.model]);
    const list = grouped.get(key) ?? [];
    list.push(entry);
    grouped.set(key, list);
  }
  const summary = Array.from(grouped.values(), (items) => {
    const { kind, risk, executor, model } = items[0]!;
    const accepted = items.filter((o) => o.accepted).length;
    const unknown = items.filter((o) => !o.complete).length;
    const cost = items.reduce((sum, o) => sum + o.cost_micros, 0);
    const first = items.filter((o) => o.first).length;
    const spread = Math.sqrt(
      items.reduce((sum, o) => sum + (o.cost_micros - cost / items.length) ** 2, 0) / items.length,
    );
    return {
      kind,
      risk,
      executor,
      model,
      orders: items.length,
      accepted,
      first,
      unknown,
      retries: items.reduce((n, a) => n + a.attempts - 1, 0),
      cost_usd: cost / 1e6,
      cost_per_accepted: unknown || !accepted ? null : cost / accepted / 1e6,
      sd_usd: unknown ? null : spread / 1e6,
    };
  });
  const eligible = summary.filter(
    (o) => o.model && o.orders >= 20 && o.cost_per_accepted !== null && o.risk === 'normal',
  );
  const comparisons = eligible.flatMap((current) => {
    const best = eligible
      .filter(
        (o) =>
          o.kind === current.kind &&
          o.executor === current.executor &&
          o.model !== current.model &&
          o.first * current.orders >= current.first * o.orders &&
          o.accepted * current.orders >= current.accepted * o.orders &&
          o.cost_per_accepted! < current.cost_per_accepted!,
      )
      .sort((a, b) => a.cost_per_accepted! - b.cost_per_accepted!)[0];
    return best
      ? [{ kind: current.kind, executor: current.executor, from: current.model, to: best.model }]
      : [];
  });
  return { entries, summary, comparisons };
}
