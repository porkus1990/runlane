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
 * - `x:st:<column>`: the source's status text last seen for a column, sent again when the card returns there.
 * - `u:<target>`: a card value that did not reach the source (`<reason>:<card hash>`), shown at the card.
 * - `s:<target>`: the value of the last push, kept until the source shows it (pull request under review).
 * - `x:url`: address of that pull request.
 */
import { hashValue, type Target } from './mapping.ts';

/** Field name of the hint for an item that disappeared. */
export const DELETED_FIELD = 'deleted';
export const GONE_MARK = 'x:gone';
export const REREAD_MARK = 'x:reread';
export const oldMark = (target: string) => `x:old:${target}`;
export const statusMark = (columnId: string) => `x:st:${columnId}`;
export const unsentMark = (target: string) => `u:${target}`;
export const sentMark = (target: string) => `s:${target}`;
export const REVIEW_URL = 'x:url';

export type LeadsVerdict =
  /** The source still shows the value from before our push. */
  | 'pending'
  /** Both sides are equal. */
  | 'same'
  /** The source did not change this field since it was last seen. */
  | 'known'
  /** Origin data without a local change: updated silently. */
  | 'take'
  /** No base for the source yet (e.g. the source now composes the field differently): remembered silently. */
  | 'baseline'
  /** Status changed on both sides, the push overwrites the source. */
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
  // Without a source base a card value changed here still waits for a person.
  if (!custom && baseExt === undefined && loc === baseLoc) return 'baseline';
  const localChanged =
    baseLoc === undefined ? loc !== ext && !(custom && loc === NOTHING) : loc !== baseLoc;
  if (custom) return localChanged ? 'keep' : 'take';
  // Only the status is sent over a change of the source; other fields wait for a decision.
  return target === 'status' && localChanged && input.willSend() ? 'send' : 'hint';
}
