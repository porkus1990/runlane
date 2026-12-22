/**
 * An approval is bound to exactly one call: this hash of plugin, tool and arguments. The server
 * stores it with the approval, the gateway checks it before it runs anything.
 */
import { createHash } from 'node:crypto';

/** JSON with sorted keys, so that the order the model wrote them in does not matter. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function callHash(pluginId: string, tool: string, input: unknown, binding?: string): string {
  return createHash('sha256')
    .update(canonical(binding ? [pluginId, tool, input, binding] : [pluginId, tool, input]))
    .digest('hex');
}
