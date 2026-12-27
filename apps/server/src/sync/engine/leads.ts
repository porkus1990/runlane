/**
 * Rule `runlane_leads`: the card belongs to Runlane. A change of the source never moves or overwrites it; it
 * becomes a hint (an open row in `sync_conflicts`) that a person takes over or dismisses. Pure decisions shared by
 * the pull and the dry run; nothing here writes.
 *
 * Marks in `base_hashes` (next to `e:<target>` and `l:<target>`):
 * - `x:gone`: the item disappeared in the source (hinted once, nothing is sent to it any more).
 * - `x:reread`: the version the last push produced. Reading it back only refreshes the external base, because a
 *   source may read a written value back differently (derived fields).
 * - `x:old:<target>`: the external value before the last push, ignored while the source still shows it (e.g. a
 *   pull request that is not merged yet).
 */
import { hashValue, type Target } from './mapping.ts';

/** Field name of the hint for an item that disappeared. */
export const DELETED_FIELD = 'deleted';
export const GONE_MARK = 'x:gone';
export const REREAD_MARK = 'x:reread';
export const oldMark = (target: string) => `x:old:${target}`;

export type LeadsVerdict =
  /** The source still shows the value from before our push. */
  | 'pending'
  /** Both sides are equal. */
  | 'same'
  /** The source did not change this field since it was last seen. */
  | 'known'
  /** Origin data without a local change: updated silently. */
  | 'take'
  /** Changed on both sides, the push overwrites the source. */
  | 'send'
  /** Origin data changed locally: left alone, no hint. */
  | 'keep'
  | 'hint';

const NOTHING = hashValue(null);

export function decideLeads(input: {
  target: Target;
  /** Hashes: external value now, card value now, both bases and the value before the last push. */
  ext: string;
  loc: string;
  baseExt: string | undefined;
  baseLoc: string | undefined;
  before: string | undefined;
  /** True if the next push would send the card value of this field. */
  willSend: () => boolean;
}): LeadsVerdict {
  const { target, ext, loc, baseExt, baseLoc, before } = input;
  const custom = target.startsWith('custom:');
  if (before !== undefined && ext === before && ext !== baseExt) return 'pending';
  if (ext === loc) return 'same';
  if (ext === baseExt) return 'known';
  const localChanged =
    baseLoc === undefined ? loc !== ext && !(custom && loc === NOTHING) : loc !== baseLoc;
  if (custom) return localChanged ? 'keep' : 'take';
  return localChanged && input.willSend() ? 'send' : 'hint';
}
