/** Private alert log with optional Slack or Teams delivery. Invoke on a timer. Only alert names and UTC timestamps leave memory. */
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

export async function forward(endpoint, warnings, fetcher = fetch) {
  if (!endpoint || !warnings.length) return;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash)
      throw new Error();
    const slack =
      url.hostname === 'hooks.slack.com' &&
      /^\/services\/[\w-]+\/[\w-]+\/[\w-]+$/.test(url.pathname);
    const teams =
      /^[a-z0-9.-]+\.(?:environment\.api\.powerplatform\.com|logic\.azure\.com)$/.test(
        url.hostname,
      ) &&
      url.pathname.includes('/workflows/') &&
      url.pathname.endsWith('/invoke') &&
      url.searchParams.has('sig');
    if (!slack && !teams) throw new Error();
    const text = 'Runlane · ' + new Date().toISOString() + ' · ' + warnings.join(', ');
    const payload = slack
      ? { text, mrkdwn: false }
      : {
          type: 'message',
          attachments: [
            {
              contentType: 'application/vnd.microsoft.card.adaptive',
              content: {
                type: 'AdaptiveCard',
                version: '1.2',
                body: [{ type: 'TextBlock', text, wrap: true }],
              },
            },
          ],
        };
    const response = await fetcher(url.href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
    });
    if (!response.ok || (slack && (await response.text()).trim() !== 'ok')) throw new Error();
    if (!slack) await response.body?.cancel();
  } catch {
    throw new Error('Alert delivery unconfirmed. Check the recipient and webhook configuration.');
  }
}
async function report(file, warnings) {
  deliver(file, warnings);
  await forward(process.env.RUNLANE_ALERT_WEBHOOK, warnings);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, file] = process.argv.slice(2);
  if (!file || !['test', 'check'].includes(mode))
    throw new Error('Usage: check-alerts.mjs test|check FILE');
  if (mode === 'test') await report(file, ['test']);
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
    await report(file, warnings);
    if (warnings.length) process.exitCode = 2;
  }
}
