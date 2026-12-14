/** German sentence for the common shapes of a cron expression, shown before it is saved. */

export const WEEKDAYS = [
  'Sonntag',
  'Montag',
  'Dienstag',
  'Mittwoch',
  'Donnerstag',
  'Freitag',
  'Samstag',
];
export const MONTHS = [
  'Januar',
  'Februar',
  'März',
  'April',
  'Mai',
  'Juni',
  'Juli',
  'August',
  'September',
  'Oktober',
  'November',
  'Dezember',
];
const ORDINALS = ['ersten', 'zweiten', 'dritten', 'vierten', 'fünften'];

const join = (items: string[]) =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} und ${items.at(-1)}`;
const pad = (n: string) => n.padStart(2, '0');
const numbers = (field: string) =>
  /^\d+(,\d+)*$/.test(field) ? field.split(',') : (null as string[] | null);

function days(dom: string, month: string, dow: string): string | null {
  if (dom === '*' && month === '*') {
    if (dow === '*') return 'täglich';
    if (dow === '1-5') return 'montags bis freitags';
    const nth = /^([0-7])#([1-5]|L)$/.exec(dow);
    if (nth) {
      const which = nth[2] === 'L' ? 'letzten' : ORDINALS[Number(nth[2]) - 1]!;
      return `jeden ${which} ${WEEKDAYS[Number(nth[1]) % 7]} im Monat`;
    }
    const list = numbers(dow);
    return list ? `jeden ${join(list.map((d) => WEEKDAYS[Number(d) % 7]!))}` : null;
  }
  if (dow !== '*') return null;
  if (month === '*') {
    if (dom === 'L') return 'am letzten Tag jedes Monats';
    const list = numbers(dom);
    return list ? `monatlich am ${join(list.map((d) => `${d}.`))}` : null;
  }
  if (/^\d+$/.test(dom) && /^\d+$/.test(month)) {
    return `jährlich am ${dom}. ${MONTHS[Number(month) - 1]}`;
  }
  return null;
}

/** `null` if the expression has no simple wording. */
export function describeCron(cron: string): string | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  const when = days(dom, month, dow);
  if (!when) return null;
  const only = when === 'täglich' ? '' : `, ${when}`;
  const everyMinute = /^\*(\/(\d+))?$/.exec(minute);
  if (everyMinute && hour === '*') {
    return `${everyMinute[2] ? `alle ${everyMinute[2]} Minuten` : 'jede Minute'}${only}`;
  }
  if (!/^\d+$/.test(minute)) return null;
  const everyHour = /^\*(\/(\d+))?$/.exec(hour);
  if (everyHour) {
    const step = everyHour[2] ? `alle ${everyHour[2]} Stunden` : 'stündlich';
    return `${step}${minute === '0' ? '' : ` (Minute ${minute})`}${only}`;
  }
  const hours = numbers(hour);
  if (!hours) return null;
  return `${when} um ${join(hours.map((h) => `${pad(h)}:${pad(minute)}`))} Uhr`;
}
