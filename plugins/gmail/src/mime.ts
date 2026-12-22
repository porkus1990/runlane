/**
 * A plain-text mail as RFC 2822 message, base64url encoded for the field `raw`:
 * https://developers.google.com/workspace/gmail/api/guides/sending
 * Non-ASCII subjects are encoded words (RFC 2047). Gmail fills in `From`.
 */
export interface Mail {
  to: string[];
  cc?: string[] | undefined;
  bcc?: string[] | undefined;
  subject: string;
  body: string;
  in_reply_to?: string | undefined;
  references?: string[] | undefined;
}

const base64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

function encodeSubject(subject: string): string {
  if (/^[\x20-\x7e]*$/.test(subject)) return subject;
  // An encoded word holds at most 75 characters; split between characters, never inside one.
  const words: string[] = [];
  let part = '';
  for (const char of subject) {
    if (Buffer.byteLength(part + char, 'utf8') > 45) {
      words.push(part);
      part = '';
    }
    part += char;
  }
  words.push(part);
  return words.map((word) => `=?UTF-8?B?${base64(word)}?=`).join('\r\n ');
}

export function buildRaw({
  to,
  cc = [],
  bcc = [],
  subject,
  body,
  in_reply_to,
  references = [],
}: Mail): string {
  // A line break in a header value would add headers, e.g. a hidden recipient.
  for (const value of [...to, ...cc, ...bcc, subject, in_reply_to ?? '', ...references]) {
    if (/[\r\n]/.test(value)) throw new Error('Empfänger und Betreff dürfen nur eine Zeile sein.');
  }
  const lines = [
    `To: ${to.join(', ')}`,
    ...(cc.length ? [`Cc: ${cc.join(', ')}`] : []),
    ...(bcc.length ? [`Bcc: ${bcc.join(', ')}`] : []),
    `Subject: ${encodeSubject(subject)}`,
    ...(in_reply_to ? [`In-Reply-To: ${in_reply_to}`, `References: ${references.join(' ')}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    ...(base64(body.replace(/\r?\n/g, '\r\n')).match(/.{1,76}/g) ?? []),
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}
