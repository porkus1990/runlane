import { idSchema } from '@werkbank/shared';
import { parseBaseUrl } from '@werkbank/providers';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';

const secret = z.string().regex(/^[\x21-\x7e]{24,512}$/);
const slug = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/);
const baseUrl = z.string().transform((value, context) => {
  try {
    return parseBaseUrl(value);
  } catch {
    context.addIssue({ code: 'custom', message: 'Invalid observability URL' });
    return z.NEVER;
  }
});
const targetSchema = z.strictObject({
  project: idSchema,
  service: slug,
  scrapeToken: secret,
  prometheus: z.strictObject({ baseUrl, token: secret }).optional(),
  grafana: z
    .strictObject({
      baseUrl,
      token: secret,
      folder: slug,
      dashboard: slug,
      datasource: slug,
      contact: slug,
      contactToken: secret,
      column: idSchema,
    })
    .optional(),
});

export type Target = z.infer<typeof targetSchema>;

export function loadTargets(source: string | undefined, ctx: AppContext) {
  const targets = new Map<string, Target>();
  if (!source) return targets;
  try {
    const inbound = new Set([ctx.config.metricsToken]);
    for (const target of z.array(targetSchema).max(100).parse(JSON.parse(source))) {
      if (targets.has(target.project)) throw new Error();
      for (const token of [target.scrapeToken, target.grafana?.contactToken]) {
        if (!token) continue;
        if (inbound.has(token)) throw new Error();
        inbound.add(token);
      }
      for (const token of [
        target.scrapeToken,
        target.prometheus?.token,
        target.grafana?.token,
        target.grafana?.contactToken,
      ]) {
        if (token) ctx.redactor.addSecret(token);
      }
      targets.set(target.project, target);
    }
  } catch {
    throw new Error('Invalid WERKBANK_OBSERVABILITY_TARGETS');
  }
  return targets;
}

export const capabilities = {
  prometheus: ['read'],
  grafana: ['read'],
} as const;

export const ranges = { '1h': 3600, '6h': 21600, '24h': 86400 };
export const range = z.enum(['1h', '6h', '24h']);
export const queries = {
  queued: 'runlane_queued_runs',
  duration: 'runlane_mean_run_duration_seconds_last_hour',
  failures: 'runlane_failed_runs_last_hour',
  runners: 'runlane_runners_online',
  backup: 'runlane_last_backup_timestamp_seconds',
  costCoverage: 'runlane_run_cost_coverage_ratio_last_hour',
  recovery: 'runlane_runners_with_missing_heartbeat',
} as const;
export const queryKey = z.enum([
  'queued',
  'duration',
  'failures',
  'runners',
  'backup',
  'costCoverage',
  'recovery',
]);
export const readQuery = z.strictObject({ metric: queryKey, range });

function upstreamError(status: number) {
  if (status === 401)
    return new AppError(422, 'observability.reconnect', 'Zugang abgelaufen. Bitte neu verbinden.');
  if (status === 403 || status === 404)
    return new AppError(404, 'observability.target_hidden', 'Das Ziel ist nicht verfügbar.');
  return new AppError(502, 'observability.unavailable', 'Der Dienst antwortet nicht wie erwartet.');
}

async function providerJson(
  fetcher: typeof fetch,
  url: URL,
  token: string,
  rateLimit: (value: string) => void,
): Promise<unknown> {
  let response;
  try {
    response = await fetcher(url, {
      headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    throw upstreamError(502);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 429) {
      const retryHeader = response.headers.get('retry-after');
      if (retryHeader && /^\d{1,8}$/.test(retryHeader)) rateLimit(retryHeader);
      else if (retryHeader && Number.isFinite(Date.parse(retryHeader)))
        rateLimit(new Date(retryHeader).toUTCString());
      throw new AppError(
        429,
        'observability.limited',
        'Zu viele Abfragen. Bitte später erneut versuchen.',
      );
    }
    throw upstreamError(response.status);
  }
  try {
    return await response.json();
  } catch {
    throw upstreamError(502);
  }
}

const matrix = z.object({
  status: z.literal('success'),
  data: z.object({
    resultType: z.literal('matrix'),
    result: z
      .array(
        z.object({
          metric: z.object({ runlane_project: idSchema, service: slug }),
          values: z.array(z.tuple([z.number(), z.string()])).max(300),
        }),
      )
      .max(1),
  }),
});

export async function readPrometheus(
  ctx: AppContext,
  target: Target,
  input: z.infer<typeof readQuery>,
  rateLimit: (value: string) => void,
) {
  const provider = target.prometheus;
  if (!provider) throw upstreamError(404);
  const step = Math.ceil(ranges[input.range] / 120);
  const end = Math.floor(Date.now() / 1000 / step) * step;
  const start = end - ranges[input.range];
  const url = new URL(`${provider.baseUrl}/api/v1/query_range`);
  const selector = `${queries[input.metric]}{runlane_project="${target.project}",service="${target.service}"}`;
  url.search = new URLSearchParams({
    query: `${selector} and (time() - timestamp(${selector}) < 120)`,
    start: String(start),
    end: String(end),
    step: String(step),
  }).toString();
  const data = matrix.safeParse(await providerJson(ctx.fetcher, url, provider.token, rateLimit));
  if (!data.success) throw upstreamError(502);
  const series = data.data.data.result[0];
  if (
    series &&
    (series.metric.runlane_project !== target.project || series.metric.service !== target.service)
  )
    throw upstreamError(404);
  const byTime = new Map<number, number>();
  for (const [time, raw] of series?.values ?? []) {
    const value = Number(raw);
    if (
      time < start ||
      time > end ||
      (time - start) % step !== 0 ||
      raw.trim() === '' ||
      !Number.isFinite(value) ||
      value < 0 ||
      (input.metric === 'costCoverage' && value > 1) ||
      (input.metric === 'backup' && value > end)
    )
      continue;
    byTime.set(time, value);
  }
  const latest = byTime.get(end);
  const points = Array.from({ length: Math.floor((end - start) / step) + 1 }, (_, index) => {
    const time = start + index * step;
    return { time, value: byTime.get(time) ?? null };
  });
  return { state: latest === undefined ? 'missing' : 'available', latest: latest ?? null, points };
}

const datasource = z.object({ type: z.literal('prometheus'), uid: slug });
const grafanaDashboard = z.object({
  dashboard: z.object({
    uid: slug,
    panels: z
      .array(
        z.object({
          datasource,
          targets: z.array(z.object({ datasource: datasource.optional() })).optional(),
        }),
      )
      .min(1),
  }),
  meta: z.object({ folderUid: slug, url: z.string() }),
});

export async function readGrafana(
  ctx: AppContext,
  target: Target,
  window: z.infer<typeof range>,
  rateLimit: (value: string) => void,
) {
  const provider = target.grafana;
  if (!provider) throw upstreamError(404);
  const data = grafanaDashboard.safeParse(
    await providerJson(
      ctx.fetcher,
      new URL(`${provider.baseUrl}/api/dashboards/uid/${provider.dashboard}`),
      provider.token,
      rateLimit,
    ),
  );
  if (!data.success) throw upstreamError(404);
  const { dashboard, meta } = data.data;
  const base = new URL(provider.baseUrl);
  const dashboardPath = `${base.pathname.replace(/\/$/, '')}/d/${provider.dashboard}`;
  if (
    meta.folderUid !== provider.folder ||
    dashboard.uid !== provider.dashboard ||
    dashboard.panels.some(
      (panel) =>
        panel.datasource.uid !== provider.datasource ||
        panel.targets?.some(
          (query) => query.datasource && query.datasource.uid !== provider.datasource,
        ),
    ) ||
    !(meta.url === dashboardPath || meta.url.startsWith(`${dashboardPath}/`))
  )
    throw upstreamError(404);
  const link = new URL(meta.url, base.origin);
  if (
    link.origin !== base.origin ||
    !(link.pathname === dashboardPath || link.pathname.startsWith(`${dashboardPath}/`))
  )
    throw upstreamError(404);
  link.search = new URLSearchParams({
    from: `now-${window}`,
    to: 'now',
    'var-service': target.service,
  }).toString();
  link.hash = '';
  return { href: link.href };
}
