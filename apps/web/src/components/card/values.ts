/** Conversion between form values and card fields. */
import type { CardKind, CardUpdate } from '@werkbank/shared';
import type { PluginView } from '../plugins/types.ts';

/** ISO timestamp as the local value of a `datetime-local` input. */
export function toLocalInput(iso: string): string {
  const date = new Date(iso);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export const fromLocalInput = (value: string): string | null =>
  value ? new Date(value).toISOString() : null;

/** Comma separated text as a list without blanks and duplicates. */
export const toList = (value: string): string[] => [
  ...new Set(
    value
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean),
  ),
];

/** Drops empty entries, so that optional settings are not stored at all. */
export const compact = <T extends object>(value: T): T =>
  Object.fromEntries(
    Object.entries(value).filter(
      ([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0),
    ),
  ) as T;

/** Card kinds of the usable plugins; for a duplicate id the first wins, as on the server. */
export function pluginKinds(plugins: PluginView[]): { id: string; label: string }[] {
  const kinds = new Map<string, string>();
  for (const plugin of plugins) {
    if (!plugin.enabled || plugin.problem) continue;
    for (const { id, label } of plugin.description?.card_kinds ?? []) {
      if (!kinds.has(id)) kinds.set(id, label);
    }
  }
  return [...kinds].map(([id, label]) => ({ id, label }));
}

/** One select value for `kind` and `custom_kind`; built-in kinds never contain a colon. */
export const toKindValue = (card: { kind: CardKind; custom_kind: string | null }): string =>
  card.kind === 'custom' && card.custom_kind ? `custom:${card.custom_kind}` : card.kind;

export function fromKindValue(value: string): CardUpdate {
  return value.startsWith('custom:')
    ? { kind: 'custom', custom_kind: value.slice('custom:'.length) }
    : // A left-over `custom_kind` would keep the plugin's default tools released.
      { kind: value as CardKind, custom_kind: null };
}
