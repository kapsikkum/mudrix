export type TimeFormatSetting = 'auto' | '12h' | '24h';
export type DateFormatSetting = 'long' | 'dmy' | 'mdy' | 'ymd';

// Display preferences are kept here (set from the settings atoms in App) so the many
// non-React formatting call sites don't each need to read them.
let timeFormatSetting: TimeFormatSetting = 'auto';
let dateFormatSetting: DateFormatSetting = 'long';
/** The system's own 12-hour choice (from the desktop app); null leaves 'auto' to the locale */
let systemHour12: boolean | null = null;

export function setDisplayFormats(
  time: TimeFormatSetting,
  date: DateFormatSetting,
  system: boolean | null = null
): void {
  timeFormatSetting = time;
  dateFormatSetting = date;
  systemHour12 = system;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

function formatNumericDate(date: Date, format: Exclude<DateFormatSetting, 'long'>): string {
  const d = pad2(date.getDate());
  const m = pad2(date.getMonth() + 1);
  const y = date.getFullYear();
  if (format === 'dmy') return `${d}/${m}/${y}`;
  if (format === 'mdy') return `${m}/${d}/${y}`;
  return `${y}-${m}-${d}`;
}

// Every message shows a time, and making a formatter costs far more than using one
const timeFormats = new Map<string, Intl.DateTimeFormat>();

export function formatTime(ts: number, locale?: string): string {
  const hour12 = timeFormatSetting === 'auto' ? systemHour12 : timeFormatSetting === '12h';
  const key = `${locale ?? ''} ${hour12}`;
  let format = timeFormats.get(key);
  if (!format) {
    const options: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
    if (hour12 !== null) options.hour12 = hour12;
    format = new Intl.DateTimeFormat(locale ? [locale] : [], options);
    timeFormats.set(key, format);
  }
  return Number.isFinite(ts) ? format.format(ts) : '';
}

export function formatDateLabel(ts: number, t: (key: string) => string, locale?: string): string {
  const date = new Date(ts);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

  if (d === today) return t('timeline.dateToday');
  if (d === yesterday) return t('timeline.dateYesterday');
  if (dateFormatSetting !== 'long') return formatNumericDate(date, dateFormatSetting);
  return date.toLocaleDateString(locale ? [locale] : [], {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
}

export function formatShortDateLabel(
  ts: number,
  t: (key: string) => string,
  locale?: string
): string {
  const date = new Date(ts);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

  if (d === today) return t('timeline.dateToday');
  if (d === yesterday) return t('timeline.dateYesterday');
  if (dateFormatSetting !== 'long') return formatNumericDate(date, dateFormatSetting);
  return date.toLocaleDateString(locale ? [locale] : [], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

export function formatRelativeTime(
  ts: number,
  t: (key: string, opts?: Record<string, unknown>) => string,
  locale?: string
): string {
  if (!Number.isFinite(ts)) return '';
  const diff = Date.now() - ts;
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return t('time.justNow');
  if (minutes < 60) return t('time.minutesAgo', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('time.hoursAgo', { count: hours });
  const days = Math.floor(hours / 24);
  if (days < 7) return t('time.daysAgo', { count: days });
  return formatShortDateLabel(ts, t, locale);
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');

  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}:${seconds}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
