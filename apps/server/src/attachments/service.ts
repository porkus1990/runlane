/**
 * Files of a card. Rows have only `card_id`: the changes of runs share the table and the folder
 * but are never listed or served here.
 */
import {
  ATTACHMENT_LIMITS,
  cleanFileName,
  type CardAttachment,
  type RunAttachment,
} from '@runlane/shared/attachments';
import { isFinalStatus, type Attachment, type Card } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { ownRun } from '../runs/state.ts';
import { readStored, removeStored, saveFile } from '../storage/files.ts';
import { attachmentType } from './type.ts';

const ofCard = (ctx: AppContext, cardId: string) =>
  ctx.repos.attachments
    .listByCard(cardId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));

const view = (row: Attachment): CardAttachment => ({
  id: row.id,
  filename: row.filename,
  mime_type: row.mime_type,
  size: row.size,
  created_at: row.created_at,
});

export const listAttachments = (ctx: AppContext, cardId: string): CardAttachment[] =>
  ofCard(ctx, cardId).map(view);

export function getAttachment(ctx: AppContext, id: string): Attachment & { card_id: string } {
  const row = ctx.repos.attachments.get(id);
  if (!row?.card_id) {
    throw new AppError(404, 'attachments.not_found', 'Anhang nicht gefunden.');
  }
  return row as Attachment & { card_id: string };
}

export function attachmentData(ctx: AppContext, row: Attachment): Buffer {
  const data = readStored(ctx, row);
  if (!data) throw new AppError(404, 'attachments.not_found', 'Anhang nicht gefunden.');
  return data;
}

function record(ctx: AppContext, card: Card, type: string, actor: string, name: string): void {
  ctx.repos.cardEvents.create({ card_id: card.id, type, actor, payload: { name } });
  ctx.events.publish({
    type: 'card.attachments',
    project_id: card.project_id,
    data: { card_id: card.id, actor },
  });
}

/**
 * Stores one upload. Counting and saving happen without an `await` in between, so parallel
 * uploads cannot pass the limit together.
 */
export function addAttachment(
  ctx: AppContext,
  card: Card,
  actor: string,
  given: string,
  data: Buffer,
): CardAttachment {
  const name = cleanFileName(given);
  if (!name || !data.length) {
    throw new AppError(400, 'attachments.empty', 'Datei und Dateiname dürfen nicht leer sein.');
  }
  if (data.length > ATTACHMENT_LIMITS.bytes) throw tooLarge();
  const mime = attachmentType(name, data);
  if (!mime) {
    throw new AppError(415, 'attachments.type', 'Dieser Dateityp ist nicht erlaubt.');
  }
  if (ofCard(ctx, card.id).length >= ATTACHMENT_LIMITS.perCard) {
    throw new AppError(409, 'attachments.limit', 'Die Karte hat schon die höchste Zahl Anhänge.');
  }
  const row = saveFile(ctx, { card_id: card.id, filename: name, mime_type: mime, data });
  record(ctx, card, 'attachment_added', actor, name);
  return view(row);
}

export const tooLarge = () =>
  new AppError(413, 'attachments.too_large', 'Die Datei ist größer als 10 MB.');

export function deleteAttachment(ctx: AppContext, card: Card, actor: string, row: Attachment) {
  removeStored(ctx, row);
  record(ctx, card, 'attachment_removed', actor, row.filename);
}

/** What the assignment of a run names; nothing if the card has no files. */
export function runAttachments(ctx: AppContext, cardId: string): { attachments?: RunAttachment[] } {
  const rows = ofCard(ctx, cardId).slice(0, ATTACHMENT_LIMITS.perCard);
  if (!rows.length) return {};
  return {
    attachments: rows.map((row) => ({
      id: row.id,
      name: row.filename,
      mime_type: row.mime_type,
      size: row.size,
      sha256: row.sha256,
    })),
  };
}

/** A file of the card, only for the runner that holds the running run, in its current epoch. */
export function readRunAttachment(
  ctx: AppContext,
  runnerId: string,
  runId: string,
  attachmentId: string,
  epoch: number | undefined,
): Buffer {
  const run = ownRun(ctx, runnerId, runId, { epoch });
  if (!run || isFinalStatus(run.status)) {
    throw new AppError(403, 'attachments.forbidden', 'Der Lauf gehört nicht zu diesem Runner.');
  }
  const row = getAttachment(ctx, attachmentId);
  if (row.card_id !== run.card_id) {
    throw new AppError(404, 'attachments.not_found', 'Anhang nicht gefunden.');
  }
  return attachmentData(ctx, row);
}
