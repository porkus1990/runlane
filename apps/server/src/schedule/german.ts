/**
 * Deterministic parser for the usual German ways to say when something runs ("jeden Montag um 8").
 * Every word has to be understood: a sentence with a part that is not covered ("außer feiertags")
 * is rejected instead of silently losing that part.
 */
import type { Schedule } from '@werkbank/shared';
import { AppError } from '../errors.ts';
import { wallTime, zonedTime, type WallTime } from './cron.ts';

/**
 * Optional second opinion for sentences the parser does not know, e.g. a small model (PLAN 7.3).
 * Its answer is validated and shown for confirmation like any other; none is registered by default.
 */
export interface ScheduleTranslator {
  translate(text: string, context: { now: Date; timeZone: string }): Promise<Schedule | null>;
}

const NUMBER_WORDS: Record<string, number> = {
  ein: 1,
  einer: 1,
  einem: 1,
  eins: 1,
  zwei: 2,
  drei: 3,
  vier: 4,
  fuenf: 5,
  sechs: 6,
  sieben: 7,
  acht: 8,
  neun: 9,
  zehn: 10,
  elf: 11,
  zwoelf: 12,
  fuenfzehn: 15,
  zwanzig: 20,
  dreissig: 30,
};
const NUM = `(\\d{1,4}|${Object.keys(NUMBER_WORDS).join('|')})`;
const toNumber = (text: string) => NUMBER_WORDS[text] ?? Number(text);

const DAYS = ['sonntag', 'montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag'];
const DAY = `(?:${DAYS.join('|')}|sonnabend)`;
const dayNumber = (word: string) =>
  word.startsWith('sonnabend') ? 6 : DAYS.findIndex((d) => word.startsWith(d));

const MONTH_NAMES = [
  'jan(?:uar)?',
  'feb(?:ruar)?',
  'maerz',
  'apr(?:il)?',
  'mai',
  'juni?',
  'juli?',
  'aug(?:ust)?',
  'sep(?:tember)?',
  'okt(?:ober)?',
  'nov(?:ember)?',
  'dez(?:ember)?',
];
const MONTH = `(?:${[...MONTH_NAMES, 'januar', 'jaenner'].join('|')})`;
const monthNumber = (word: string) =>
  word === 'jaenner' ? 1 : MONTH_NAMES.findIndex((m) => new RegExp(`^${m}$`).test(word)) + 1;

const ORDINAL: Record<string, string> = {
  ersten: '1',
  '1.': '1',
  zweiten: '2',
  '2.': '2',
  dritten: '3',
  '3.': '3',
  vierten: '4',
  '4.': '4',
  letzten: 'L',
};

/** Words without meaning of their own; anything else left over means "not understood". */
const FILLERS = new Set(
  'um gegen uhr am an im und jeweils immer dann bitte ausfuehren starten laeuft laufen soll die karte den der jede jeden jedes mal einmal ab jetzt'.split(
    ' ',
  ),
);

const fail = (message: string) => new AppError(400, 'schedule.not_understood', message);
const notUnderstood = () =>
  fail('Das habe ich nicht verstanden. Beispiele: „jeden Montag um 8“, „morgen um 14:30“.');

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[!?;]|,|(?<!\d)\.(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The sentence, from which understood parts are cut out. */
class Sentence {
  text: string;
  constructor(text: string) {
    this.text = ` ${text} `;
  }
  /** Removes the first match of a pattern that starts and ends at word borders. */
  take(pattern: string): RegExpExecArray | null {
    const match = new RegExp(`(?<=\\s)(?:${pattern})(?=\\s)`).exec(this.text);
    if (match) {
      this.text = `${this.text.slice(0, match.index)} ${this.text.slice(match.index + match[0].length)}`;
    }
    return match;
  }
  rest(): string[] {
    return this.text.split(' ').filter((word) => word && !FILLERS.has(word));
  }
}

interface Time {
  hour: number;
  minute: number;
}
type Period = 'morning' | 'noon' | 'afternoon' | 'evening' | 'night';

const PERIODS: [string, Period][] = [
  ['morgens|frueh|vormittags|morgen frueh', 'morning'],
  ['mittags', 'noon'],
  ['nachmittags', 'afternoon'],
  ['abends', 'evening'],
  ['nachts', 'night'],
];

function time(hour: number, minute: number): Time {
  if (hour === 24 && minute === 0) return { hour: 0, minute };
  if (hour > 23 || minute > 59) throw fail('Diese Uhrzeit gibt es nicht.');
  return { hour, minute };
}

/** "abends um 8" means 20:00. */
function shift({ hour, minute }: Time, period: Period | null): Time {
  if ((period === 'afternoon' || period === 'evening') && hour < 12) hour += 12;
  else if (period === 'noon' && hour < 4) hour += 12;
  else if (period === 'night' && hour === 12) hour = 0;
  else if (period === 'night' && hour >= 9 && hour < 12) hour += 12;
  return { hour, minute };
}

function takeTimes(s: Sentence): Time[] {
  const times: Time[] = [];
  let period: Period | null = null;
  for (const [words, name] of PERIODS) if (s.take(words)) period = name;

  const spoken = `(?:(?:um|gegen) )?(halb|viertel nach|viertel vor|dreiviertel) ${NUM}(?: uhr)?`;
  for (let m = s.take(spoken); m; m = s.take(spoken)) {
    const hour = toNumber(m[2]!);
    if (m[1] === 'viertel nach') times.push(time(hour, 15));
    else if (m[1] === 'halb') times.push(time((hour + 23) % 24, 30));
    else times.push(time((hour + 23) % 24, 45));
  }

  const one = '\\d{1,2}(?:[:.]\\d{2})?';
  const list = `${one}(?: uhr)?(?: (?:und )?(?:um )?${one}(?: uhr)?)*`;
  // A number is a time only next to "um", "gegen", "Uhr" or a colon.
  const match =
    s.take(`(?:um|gegen) ${list}`) ??
    s.take(`(?:${one} (?:und )?)*${one} uhr(?: \\d{2})?`) ??
    s.take('\\d{1,2}:\\d{2}(?: (?:und )?\\d{1,2}:\\d{2})*');
  if (match) {
    const words = match[0].replace(/uhr (\d{2})$/, ':$1').replace(/ :/, ':');
    for (const [, hour, minute] of words.matchAll(/(\d{1,2})(?:[:.](\d{2}))?/g)) {
      times.push(time(Number(hour), Number(minute ?? 0)));
    }
  }
  if (times.length === 0) {
    if (s.take('mitternacht')) return [{ hour: 0, minute: 0 }];
    if (period === 'noon') return [{ hour: 12, minute: 0 }];
  }
  return times.map((t) => shift(t, period));
}

interface DateParts {
  day: number;
  month: number;
  year: number | null;
}

function validDate({ day, month, year }: DateParts): DateParts {
  // 2028 is a leap year: without a year, 29.02. is allowed.
  const check = new Date(Date.UTC(year ?? 2028, month - 1, day));
  if (month < 1 || month > 12 || check.getUTCDate() !== day) {
    throw fail('Dieses Datum gibt es nicht.');
  }
  return { day, month, year };
}

const fullYear = (text: string | undefined) =>
  text === undefined ? null : text.length === 2 ? 2000 + Number(text) : Number(text);

const DATE = `(\\d{1,2})\\.(?:(\\d{1,2})\\.(\\d{4}|\\d{2})?| (${MONTH})(?: (\\d{4}))?)`;

function dateOf(match: RegExpExecArray, at = 1): DateParts {
  return validDate({
    day: Number(match[at]),
    month: match[at + 1] ? Number(match[at + 1]) : monthNumber(match[at + 3]!),
    year: fullYear(match[at + 2] ?? match[at + 4]),
  });
}

export interface ParseContext {
  now: Date;
  timeZone: string;
}

export function parseGerman(input: string, { now, timeZone: tz }: ParseContext): Schedule {
  const s = new Sentence(normalize(input));
  const today = wallTime(now, tz);
  const at = (date: Partial<WallTime>, t: Time) => zonedTime({ ...today, ...date, ...t }, tz);
  const once = (date: Date): Schedule => {
    if (s.rest().length > 0) throw notUnderstood();
    if (date.getTime() <= now.getTime()) throw fail('Der Zeitpunkt liegt in der Vergangenheit.');
    return { at: date.toISOString() };
  };

  let until: string | null = null;
  const end = s.take(`bis (?:zum |einschliesslich )?${DATE}`);
  if (end) {
    const date = dateOf(end);
    const endOfDay = { day: date.day, month: date.month, hour: 23, minute: 59 };
    let value = at({ ...endOfDay, year: date.year ?? today.year }, { hour: 23, minute: 59 });
    if (date.year === null && value <= now) {
      value = at({ ...endOfDay, year: today.year + 1 }, { hour: 23, minute: 59 });
    }
    until = value.toISOString();
  }
  const cron = (minute: string, hour: string, dom = '*', month = '*', dow = '*'): Schedule => {
    if (s.rest().length > 0) throw notUnderstood();
    return { cron: `${minute} ${hour} ${dom} ${month} ${dow}`, tz, until };
  };

  // "in 2 Stunden"
  const relative = s.take(`in ${NUM}(?: einer)? (minuten?|stunden?|tagen?|wochen?)`);
  if (relative) {
    const n = toNumber(relative[1]!);
    const unit = relative[2]!;
    if (unit.startsWith('minute') || unit.startsWith('stunde')) {
      const step = unit.startsWith('minute') ? 60_000 : 3_600_000;
      return once(new Date(Math.ceil(now.getTime() / 60_000) * 60_000 + n * step));
    }
    const [t = { hour: today.hour, minute: today.minute }] = takeTimes(s);
    return once(at({ day: today.day + n * (unit.startsWith('woche') ? 7 : 1) }, t));
  }

  // Weekday sets, shared by intervals and fixed times.
  let weekdays: string | null = null;
  const range = s.take(`(?:von )?(${DAY})s? bis (${DAY})s?`);
  if (range) {
    const [from, to] = [dayNumber(range[1]!), dayNumber(range[2]!)];
    if (from === to) throw notUnderstood();
    weekdays =
      from < to
        ? `${from}-${to}`
        : Array.from({ length: ((to - from + 7) % 7) + 1 }, (_, i) => (from + i) % 7).join(',');
  } else if (
    s.take('(?:an )?werktags|an werktagen|jeden werktag|wochentags|unter der woche|an wochentagen')
  ) {
    weekdays = '1-5';
  } else if (s.take('(?:am|an|jedes) wochenenden?|wochenends')) {
    weekdays = '6,0';
  }

  // Intervals
  let every: { n: number; unit: string } | null = null;
  const interval = s.take(`(?:alle|jede|jeden) ${NUM}\\.? (minuten|stunden|tage|wochen|monate)`);
  if (interval) every = { n: toNumber(interval[1]!), unit: interval[2]! };
  else if (s.take('jede minute|minuetlich')) every = { n: 1, unit: 'minuten' };
  else if (s.take('(?:alle|jede) halbe stunde|halbstuendlich')) every = { n: 30, unit: 'minuten' };
  else if (s.take('jede viertelstunde|viertelstuendlich')) every = { n: 15, unit: 'minuten' };
  else if (s.take('jede stunde|stuendlich')) every = { n: 1, unit: 'stunden' };
  if (every) {
    const { n, unit } = every;
    const size = unit === 'minuten' ? 60 : unit === 'stunden' ? 24 : 0;
    // Cron restarts its steps every hour or day, so only divisors give regular distances.
    if (n < 1 || size === 0 || n >= size || size % n !== 0) {
      throw fail(
        `„Alle ${n} ${unit}“ lässt sich nicht als regelmäßiger Zeitplan ausdrücken. Möglich sind z. B. alle 5, 15 oder 30 Minuten und alle 2, 3, 4, 6 oder 12 Stunden.`,
      );
    }
    const step = n === 1 ? '*' : `*/${n}`;
    const dow = weekdays ?? '*';
    return unit === 'minuten' ? cron(step, '*', '*', '*', dow) : cron('0', step, '*', '*', dow);
  }

  // Calendar forms: find the days first, then the time.
  let dom = '*';
  let month = '*';
  let dow = weekdays ?? '*';
  let recurring = weekdays !== null;
  let date: Partial<WallTime> | null = null;
  let nextWeek = false;
  let weekly: number | null = null;

  const yearly = s.take('jedes jahr|jaehrlich|jedes jahres');
  const ofMonth = '(?:im|des|jedes|jeden|eines jeden|von jedem) monats?';
  const nth = s.take(
    `(?:(?:jeden|am) )?(${Object.keys(ORDINAL).join('|').replaceAll('.', '\\.')}) (${DAY}) ${ofMonth}`,
  );
  const lastDay = nth
    ? null
    : s.take(`(?:am )?(?:(?:jeden )?letzten tag ${ofMonth}|(?:jedes |am )?monatsende)`);
  const monthly =
    nth || lastDay
      ? null
      : (s.take(`(?:am |jeden )?(\\d{1,2}|ersten)\\.?(?: tag)? ${ofMonth}`) ??
        s.take('(?:monatlich|jeden monat) (?:am )?(\\d{1,2}|ersten)\\.?'));

  if (nth) {
    dow = `${dayNumber(nth[2]!)}#${ORDINAL[nth[1]!]}`;
    recurring = true;
  } else if (lastDay) {
    dom = 'L';
    recurring = true;
  } else if (monthly) {
    const day = monthly[1] === 'ersten' ? 1 : Number(monthly[1]);
    if (day < 1 || day > 31) throw fail('Dieses Datum gibt es nicht.');
    dom = String(day);
    recurring = true;
  } else if (yearly) {
    const match = s.take(`(?:am )?${DATE}`);
    if (!match) throw notUnderstood();
    const parts = dateOf(match);
    dom = String(parts.day);
    month = String(parts.month);
    recurring = true;
  } else if (!recurring) {
    const daily = s.take(
      'jeden tag|taeglich|jeden (?:morgen|vormittag|mittag|nachmittag|abend)|jede nacht',
    );
    if (daily) {
      recurring = true;
      // "jeden Abend um 8" carries the time of day.
      if (/abend|nachmittag/.test(daily[0])) s.text += 'abends ';
      else if (/ mittag$/.test(daily[0])) s.text += 'mittags ';
    } else {
      const days: number[] = [];
      const marker = s.take('jeden|jede woche(?: am)?|woechentlich(?: am)?|immer');
      const next = s.take('(?:am )?(?:naechsten|kommenden)');
      let plural = false;
      const oneDay = `(?:(?:am|und|jeden) )*(${DAY})(s?)`;
      for (let m = s.take(oneDay); m; m = s.take(oneDay)) {
        days.push(dayNumber(m[1]!));
        plural ||= m[2] === 's';
      }
      if (days.length > 0 && (marker || plural)) {
        dow = [...new Set(days)].join(',');
        recurring = true;
      } else if (days.length === 1) {
        weekly = days[0]!;
        nextWeek = next !== null;
      } else if (days.length > 1 || marker) {
        throw notUnderstood();
      } else {
        const day = s.take('heute|uebermorgen|morgen');
        const fixed = day ? null : s.take(`(?:am )?${DATE}`);
        if (day) {
          const add = { heute: 0, morgen: 1, uebermorgen: 2 }[day[0] as 'heute'];
          date = { day: today.day + add };
        } else if (fixed) {
          const parts = dateOf(fixed);
          date = { day: parts.day, month: parts.month, year: parts.year ?? today.year };
          if (parts.year === null && at(date, { hour: 23, minute: 59 }) <= now) {
            date.year = today.year + 1;
          }
        }
      }
    }
  }

  const times = takeTimes(s);
  if (times.length === 0) {
    if (recurring || date || weekly !== null) {
      throw fail('Bitte eine Uhrzeit angeben, z. B. „um 8 Uhr“.');
    }
    throw notUnderstood();
  }
  const minutes = new Set(times.map((t) => t.minute));

  if (recurring) {
    if (minutes.size > 1) {
      throw fail('Mehrere Uhrzeiten gehen nur mit derselben Minute, z. B. „um 8 und 17 Uhr“.');
    }
    const hours = [...new Set(times.map((t) => t.hour))].sort((a, b) => a - b);
    return cron(String(times[0]!.minute), hours.join(','), dom, month, dow);
  }
  if (until) throw notUnderstood();
  if (times.length > 1) throw fail('Ein einmaliger Termin hat nur eine Uhrzeit.');
  const t = times[0]!;
  if (weekly !== null) {
    const weekday = new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay();
    let add = (weekly - weekday + 7) % 7;
    if (add === 0 && (nextWeek || at({}, t) <= now)) add = 7;
    return once(at({ day: today.day + add }, t));
  }
  if (date) return once(at(date, t));
  // Just "um 18 Uhr": today, or tomorrow if that has passed.
  const todayAt = at({}, t);
  return once(todayAt > now ? todayAt : at({ day: today.day + 1 }, t));
}
