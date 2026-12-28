import { hoursMinutes } from '../../lib/format/format';

/** Dollars short enough for a tile or an axis: $0, $7.32, $183, $1.2k. */
export function usd(value: number): string {
  if (value === 0) {
    return '$0';
  }
  if (value >= 1000) {
    return `$${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  }
  if (value >= 100) {
    return `$${Math.round(value)}`;
  }
  return value < 0.01 ? '<$0.01' : `$${value.toFixed(2)}`;
}

/** Working time: 45 min, 2.5 h, 159 h. */
export function hours(ms: number): string {
  const minutes = ms / 60_000;
  if (minutes < 60) {
    return `${Math.round(minutes)} min`;
  }
  const value = minutes / 60;
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} h`;
}

const WEEKDAY = new Intl.DateTimeFormat('en', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** `2026-11-03` as `Tue, Nov 3`. */
export function longDayLabel(day: string): string {
  return WEEKDAY.format(Date.parse(`${day}T00:00:00Z`));
}

/** Round axis ticks from 0 to at least `max`: 0, 5, 10, 15 or 0, 50, 100. Counts get whole steps. */
export function ticks(max: number, { count = 4, whole = false }: { count?: number; whole?: boolean } = {}): number[] {
  if (max <= 0) {
    return [0, 1];
  }
  const raw = max / count;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const nice = [1, 2, 2.5, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate >= raw) ?? raw;
  const step = whole ? Math.max(1, Math.ceil(nice)) : nice;
  const result: number[] = [];
  for (let value = 0; value < max + step; value += step) {
    result.push(Math.round(value * 1000) / 1000);
    if (value >= max) {
      break;
    }
  }
  return result;
}

const WHOLE_USD = new Intl.NumberFormat('en', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

/** Whole dollars with thousands separators: $0, $86, $7,942. */
export function wholeUsd(value: number): string {
  return WHOLE_USD.format(value);
}

const DAY_MONTH = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** `2026-12-24` as `24 Dec`, day first. It takes the parts of the `en` formatter, since en-GB writes `Sept`. */
export function dayMonth(day: string): string {
  const parts = DAY_MONTH.formatToParts(Date.parse(`${day}T00:00:00Z`));
  const part = (type: string): string => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('day')} ${part('month')}`;
}

/** A whole share: `34%`, `—` with no whole, `<1%` for a part that rounds to nothing, and at most `99%` below the whole. */
export function wholeShare(part: number, whole: number): string {
  if (whole === 0) {
    return '—';
  }
  if (part === whole) {
    return '100%';
  }
  const rounded = Math.min(99, Math.round((part / whole) * 100));
  if (rounded === 0) {
    return part > 0 ? '<1%' : '0%';
  }
  return `${rounded}%`;
}

/** An hour of the day from its two-digit key: `03` as `03:00`. */
export function hourLabel(hour: string): string {
  return `${hour}:00`;
}

/** A long duration in words: `35 minutes`, `1 minute`, `29 hours`, `1 hour`. Under an hour it is minutes, else whole hours. */
export function spanInWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) {
    return minutes === 1 ? '1 minute' : `${minutes} minutes`;
  }
  const hours = Math.round(ms / 3_600_000);
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

/** A duration axis label: `0`, `30 min`, `1 h`, `1 h 30 min`, from `hoursMinutes` without a trailing `0 min`. */
export function tickSpan(ms: number): string {
  if (ms === 0) {
    return '0';
  }
  return hoursMinutes(ms).replace(/ 0 min$/, '');
}
