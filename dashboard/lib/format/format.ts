export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${rest}s`;
  }
  return `${rest}s`;
}

/** A time as hours and minutes: `6 h 13 min`, `27 min`, or `under 1 min`. */
export function hoursMinutes(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) {
    return 'under 1 min';
  }
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

/** A time as hours and zero-padded minutes: `24 h 07 min`, `27 min`, or `under 1 min`. */
export function spanWords(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) {
    return 'under 1 min';
  }
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${String(minutes % 60).padStart(2, '0')} min` : `${minutes} min`;
}

/** A rough time: whole hours from one hour up (`10 h`), else as `spanWords`. */
export function aboutSpan(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  return hours > 0 ? `${hours} h` : spanWords(ms);
}

export function money(usd: number): string {
  if (usd === 0) {
    return '$0';
  }
  return usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`;
}

/** Dollars without cents: `$142`. */
export function wholeDollars(usd: number): string {
  return `$${new Intl.NumberFormat('en', { maximumFractionDigits: 0 }).format(usd)}`;
}

export function count(value: number): string {
  return new Intl.NumberFormat('en').format(value);
}

/** The word for a count: `one` for 1, `many` for every other number. The caller writes the number. */
export function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

export function tokens(value: number): string {
  const n = Math.round(value);
  if (n < 1000) {
    return String(n);
  }
  const thousands = Math.round(n / 1000);
  if (thousands < 1000) {
    return `${thousands}k`;
  }
  const text = (Math.round(n / 100_000) / 10).toFixed(1);
  return text.endsWith('.0') ? `${text.slice(0, -2)}M` : `${text}M`;
}

/** One decimal, without a trailing `.0`. */
function oneDecimal(value: number): string {
  const text = (Math.round(value * 10) / 10).toFixed(1);
  return text.endsWith('.0') ? text.slice(0, -2) : text;
}

/** Memory as KB below 1 MB, MB below 1024 MB, else GB, with at most one decimal. */
export function memory(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb < 1) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  const rounded = Math.round(mb * 10) / 10;
  return rounded < 1024 ? `${oneDecimal(mb)} MB` : `${oneDecimal(mb / 1024)} GB`;
}

/** CPU as cores: percent of one core divided by 100, with one decimal. */
export function cores(percent: number): string {
  return (percent / 100).toFixed(1);
}

export function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(
    date,
  );
}

/** The time of day of an ISO time, `HH:MM:SS`. */
export function clock(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium' }).format(date);
}

/** The time of day of an ISO time in the viewer's time, `HH:MM`. */
export function localTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : new Intl.DateTimeFormat('en-GB', { timeStyle: 'short' }).format(date);
}

/** The weekday and time of day of an ISO time in the viewer's time, `Mon 20:03`. */
export function weekdayTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const options = { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const;
  return new Intl.DateTimeFormat('en-GB', options).format(date).replace(',', '');
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole local calendar days from `iso` to `now`, or null for an invalid time. */
function daysAgo(iso: string, now: Date): number | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const day = (value: Date): number => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  return Math.round((day(now) - day(date)) / DAY_MS);
}

function monthDay(iso: string): string {
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date(iso));
}

/** How long ago a time was: `now`, `3m`, `2h` the same day, `yesterday`, then `Nov 9`. */
export function relative(iso: string, now: Date): string {
  const days = daysAgo(iso, now);
  if (days === null) {
    return iso;
  }
  const minutes = Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (days <= 0 && minutes < 1) {
    return 'now';
  }
  if (days <= 0) {
    return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`;
  }
  return days === 1 ? 'yesterday' : monthDay(iso);
}

/** The local day of a date as `YYYY-MM-DD`. */
export function localDay(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The heading of a day group: `Today`, `Yesterday` or `Nov 10`. */
export function dayLabel(iso: string, now: Date): string {
  const days = daysAgo(iso, now);
  if (days === null) {
    return iso;
  }
  if (days <= 0) {
    return 'Today';
  }
  return days === 1 ? 'Yesterday' : monthDay(iso);
}
