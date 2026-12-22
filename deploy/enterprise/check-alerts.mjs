/** Operator-side local recipient. Invoke on a timer. Only alert names and UTC timestamps leave memory. */
import { appendFileSync, openSync, closeSync, constants } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function evaluateMetrics(text, now = Date.now() / 1000) {
  const metrics = new Map();
  for (const line of text.split('\n')) {
    const row = /^runlane_([a-z_]+) ([0-9]+(?:\.[0-9]+)?)$/.exec(line);
    if (row) metrics.set(row[1], Number(row[2]));
  }
  function read(key) {
    const value = metrics.get(key);
    if (!Number.isFinite(value)) throw new Error('Invalid or missing metric ' + key);
    return value;
  }
  const warnings = [];
  if (read('backup_enabled') && now - read('last_backup_timestamp_seconds') > 93600)
    warnings.push('backup-overdue');
  if (read('budget_warning')) warnings.push('budget');
  if (read('runs_lost_last_hour')) warnings.push('runner-lost');
  if (read('queued_runs') && !read('runners_online')) warnings.push('queue-blocked');
  return warnings;
}

export function deliver(file, warnings) {
  if (!warnings.length) return;
  const fd = openSync(
    file,
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    appendFileSync(fd, JSON.stringify({ time: new Date().toISOString(), warnings }) + '\n');
  } finally {
    closeSync(fd);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, file] = process.argv.slice(2);
  if (!file || !['test', 'check'].includes(mode))
    throw new Error('Usage: check-alerts.mjs test|check FILE');
  if (mode === 'test') deliver(file, ['test']);
  else {
    const url = new URL('/metrics', process.env.WERKBANK_PUBLIC_URL);
    const token = process.env.WERKBANK_METRICS_TOKEN;
    const local =
      url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
    if (!token || (!local && url.protocol !== 'https:') || url.username || url.password)
      throw new Error('Configure the private metrics URL and token');
    let warnings;
    try {
      const response = await fetch(url, {
        headers: { authorization: 'Bearer ' + token },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error('Metrics unavailable');
      warnings = evaluateMetrics(await response.text());
    } catch {
      warnings = ['unavailable'];
    }
    deliver(file, warnings);
    if (warnings.length) process.exitCode = 2;
  }
}
