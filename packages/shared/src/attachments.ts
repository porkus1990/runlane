/** Files people attach to a card, and what of them goes to the runner of a run. */
import { z } from 'zod';
import { idSchema } from './common.ts';

export const ATTACHMENT_LIMITS = {
  /** Bytes per file. */
  bytes: 10 * 1024 * 1024,
  perCard: 20,
  /** UTF-8 bytes of a file name. */
  nameBytes: 150,
} as const;

export const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

/** Allowed endings; `image` and `text` are decided further by the content. */
export const ATTACHMENT_EXTENSIONS = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
  gif: 'image',
  pdf: 'application/pdf',
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
} as const;
export type AttachmentExtension = keyof typeof ATTACHMENT_EXTENSIONS;

/** Value of the `accept` attribute of the file field; on a phone it offers camera and gallery. */
export const ATTACHMENT_ACCEPT = [
  ...IMAGE_MIME_TYPES,
  ...Object.keys(ATTACHMENT_EXTENSIONS).map((ext) => `.${ext}`),
].join(',');

export function attachmentExtension(name: string): AttachmentExtension | null {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return name.includes('.') && Object.hasOwn(ATTACHMENT_EXTENSIONS, ext)
    ? (ext as AttachmentExtension)
    : null;
}

export const isImageType = (mime: string): boolean =>
  (IMAGE_MIME_TYPES as readonly string[]).includes(mime);

const bytes = (text: string) => new TextEncoder().encode(text).length;

/**
 * A given file name as a single harmless path component: no folders, no control or direction
 * characters, no leading dot or dash, bounded length. `''` if nothing is left.
 */
export function cleanFileName(raw: string): string {
  const last = raw.split(/[/\\]/).at(-1)!;
  let name = last
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '')
    .replace(/[<>:"|?*]/g, '_')
    .trim()
    .replace(/^[.\-\s]+/, '');
  if (bytes(name) <= ATTACHMENT_LIMITS.nameBytes) return name;
  const dot = name.lastIndexOf('.');
  const ending = dot > 0 && name.length - dot <= 10 ? name.slice(dot) : '';
  const stem = [...name.slice(0, name.length - ending.length)];
  while (bytes(stem.join('') + ending) > ATTACHMENT_LIMITS.nameBytes) stem.pop();
  name = stem.join('') + ending;
  return name;
}

/** An attachment as the runner gets it with its assignment. */
export const runAttachmentSchema = z.object({
  id: idSchema,
  name: z.string().max(1000),
  mime_type: z.string().max(100),
  size: z.number().int().nonnegative().max(ATTACHMENT_LIMITS.bytes),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type RunAttachment = z.infer<typeof runAttachmentSchema>;

/** An attachment as the web app lists it. */
export interface CardAttachment {
  id: string;
  filename: string;
  mime_type: string;
  size: number;
  created_at: string;
}
