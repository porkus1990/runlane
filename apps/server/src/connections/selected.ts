import { BOUNDED_SOURCES } from '@werkbank/shared';
import { AppError } from '../errors.ts';
import { azureConfig, azureEndpoint } from './azure.ts';

// Only providers with a fixed API host and a bounded selected-object read.
export const selectedTypes = BOUNDED_SOURCES;
function invalid(): never {
  throw new AppError(400, 'common.validation', 'Ziel und Zugang prüfen.');
}
export function selectedConfig(
  type: string,
  input: Record<string, unknown>,
): Record<string, string> {
  if (type === 'azure_devops') return azureConfig(input);
  const scope = String(input['scope'] ?? '').trim();
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(scope)) invalid();
  if (type === 'stripe' && !/^acct_[a-zA-Z0-9]{1,80}$/.test(scope)) invalid();
  const tenant = String(input['tenant'] ?? '')
    .trim()
    .toLowerCase();
  const email = String(input['email'] ?? '').trim();
  const hosted = ['confluence', 'zendesk', 'freshdesk', 'hubspot'].includes(type);
  const basic = ['confluence', 'zendesk'].includes(type);
  if (hosted && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(tenant)) invalid();
  if (type === 'hubspot' && !/^[1-9]\d+$/.test(tenant)) invalid();
  if (basic && (!/^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/.test(email) || email.length > 254)) invalid();
  return { scope, ...(hosted && { tenant }), ...(basic && { email }) };
}
export function stripeSecret(input: string) {
  const result = /^(rk_test_[A-Za-z0-9]{8,})(?::(whsec_[A-Za-z0-9]{8,}))?$/.exec(input);
  if (!result) invalid();
  return { key: result[1]!, signing: result[2] };
}
export function selectedEndpoint(
  type: string,
  input: Record<string, unknown>,
  secret: string,
): {
  url: string;
  probe: string;
  headers: Record<string, string>;
  valid: (data: Record<string, unknown>) => boolean;
} {
  if (type === 'azure_devops') return azureEndpoint(input, secret);
  const { scope, tenant, email } = selectedConfig(type, input);
  const bearer = { Authorization: 'Bearer ' + secret };
  const basic = (value: string) => ({
    Authorization: 'Basic ' + Buffer.from(value).toString('base64'),
  });
  switch (type) {
    case 'stripe': {
      const { key } = stripeSecret(secret);
      return {
        url: 'https://api.stripe.com/v1',
        probe: '/account',
        headers: { Authorization: 'Bearer ' + key },
        valid: (d: Record<string, unknown>) => d.id === scope,
      };
    }
    case 'figma':
      return {
        url: 'https://api.figma.com/v1',
        probe: '/files/' + scope + '?depth=1',
        headers: { 'X-Figma-Token': secret },
        valid: (d: Record<string, unknown>) => !!d.version,
      };
    case 'asana':
      return {
        url: 'https://app.asana.com/api/1.0',
        probe: '/projects/' + scope + '?opt_fields=gid',
        headers: bearer,
        valid: (d: Record<string, unknown>) => (d.data as { gid?: string })?.gid === scope,
      };
    case 'clickup':
      return {
        url: 'https://api.clickup.com/api/v2',
        probe: '/list/' + scope,
        headers: { Authorization: secret },
        valid: (d: Record<string, unknown>) => String(d.id) === scope,
      };
    case 'trello': {
      const pair = /^([A-Za-z0-9_-]{8,128}):([A-Za-z0-9_-]{8,512})$/.exec(secret);
      if (!pair) invalid();
      return {
        url: 'https://api.trello.com/1',
        probe: '/boards/' + scope + '?fields=id',
        headers: {
          Authorization:
            'OAuth oauth_consumer_key="' + pair[1] + '", oauth_token="' + pair[2] + '"',
        },
        valid: (d: Record<string, unknown>) => d.id === scope,
      };
    }
    case 'confluence':
      return {
        url: 'https://' + tenant + '.atlassian.net/wiki/api/v2',
        probe: '/spaces/' + scope,
        headers: basic(email + ':' + secret),
        valid: (d: Record<string, unknown>) => d.id === scope,
      };
    case 'freshdesk':
      return {
        url: 'https://' + tenant + '.freshdesk.com/api/v2',
        probe: '/groups/' + scope,
        headers: basic(secret + ':X'),
        valid: (d: Record<string, unknown>) => String(d.id) === scope,
      };
    case 'zendesk':
      return {
        url: 'https://' + tenant + '.zendesk.com/api/v2',
        probe: '/groups/' + scope + '.json',
        headers: basic(email + '/token:' + secret),
        valid: (d: Record<string, unknown>) => String((d.group as { id?: number })?.id) === scope,
      };
    case 'hubspot':
      return {
        url: 'https://api.hubapi.com',
        probe: '/account-info/v3/details',
        headers: bearer,
        valid: (d: Record<string, unknown>) => String(d.portalId) === tenant,
      };
    default:
      return invalid();
  }
}
