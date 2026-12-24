/** Which type an uploaded file has: the ending must be allowed and the content must fit it. */
import { ATTACHMENT_EXTENSIONS, attachmentExtension } from '@runlane/shared/attachments';

const starts = (data: Buffer, bytes: number[] | string, at = 0) =>
  data.subarray(at, at + bytes.length).equals(Buffer.from(bytes as string));

function imageType(data: Buffer): string | null {
  if (starts(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts(data, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts(data, 'GIF87a') || starts(data, 'GIF89a')) return 'image/gif';
  if (starts(data, 'RIFF') && starts(data, 'WEBP', 8)) return 'image/webp';
  return null;
}

/** Plain UTF-8 text that is not a web page or a vector image under another ending. */
function isText(data: Buffer): boolean {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return false;
  }
  if (text.includes('\0')) return false;
  const head = text.slice(0, 1000).replace(/^(\s|<!--[\s\S]*?-->)+/, '');
  return !/^<(!doctype\s+html|html|head|body|script|svg|\?xml)\b/i.test(head);
}

/** The type to serve the file as, or `null` if it is not accepted. */
export function attachmentType(name: string, data: Buffer): string | null {
  const ext = attachmentExtension(name);
  if (!ext) return null;
  const kind = ATTACHMENT_EXTENSIONS[ext];
  if (kind === 'image') return imageType(data);
  if (kind === 'application/pdf') return starts(data, '%PDF-') ? kind : null;
  return isText(data) ? kind : null;
}
