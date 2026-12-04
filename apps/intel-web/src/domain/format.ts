// Number and date formatting for Brazilian data. Every helper reads for a Simplified Chinese reader
// by default; the trailing `locale` argument switches separators to pt-BR (R$ 49,90).
// Large magnitudes use 万 / 亿 in Chinese and mil / mi / bi in Portuguese; currency keeps its own
// symbol (R$, US$, ¥).
import type { Locale } from '../i18n/types.ts';

const DASH = '—';

function fixed(value: number, digits: number, locale: Locale = 'zh-CN'): string {
  return value.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtNumber(value: number | null | undefined, digits = 0, locale: Locale = 'zh-CN'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return fixed(value, digits, locale);
}

export function fmtCompact(value: number | null | undefined, locale: Locale = 'zh-CN'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  const abs = Math.abs(value);
  if (locale === 'pt-BR') {
    if (abs >= 1e9) return `${fixed(value / 1e9, 2, locale)} bi`;
    if (abs >= 1e6) return `${fixed(value / 1e6, abs >= 1e8 ? 0 : 1, locale)} mi`;
    if (abs >= 1e4) return `${fixed(value / 1e3, abs >= 1e5 ? 0 : 1, locale)} mil`;
  } else {
    if (abs >= 1e8) return `${fixed(value / 1e8, 2)} 亿`;
    if (abs >= 1e4) return `${fixed(value / 1e4, abs >= 1e6 ? 0 : 1)} 万`;
  }
  return fixed(value, abs < 10 && !Number.isInteger(value) ? 2 : 0, locale);
}

export function fmtBrl(value: number | null | undefined, digits = 2, locale: Locale = 'zh-CN'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  const sign = value < 0 ? '−' : '';
  return `${sign}R$ ${fixed(Math.abs(value), digits, locale)}`;
}

export function fmtCny(value: number | null | undefined, digits = 2, locale: Locale = 'zh-CN'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  const sign = value < 0 ? '−' : '';
  return `${sign}¥${fixed(Math.abs(value), digits, locale)}`;
}

export function fmtUsdCompact(value: number | null | undefined, locale: Locale = 'zh-CN'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return `US$ ${fmtCompact(value, locale)}`;
}

export function fmtPct(value: number | null | undefined, digits = 2, locale: Locale = 'zh-CN'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return `${fixed(value, digits, locale)}%`;
}

export function fmtSignedPct(value: number | null | undefined, digits = 2, locale: Locale = 'zh-CN'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  const sign = value > 0 ? '+' : value < 0 ? '−' : '±';
  return `${sign}${fixed(Math.abs(value), digits, locale)}%`;
}

export function fmtSigned(value: number | null | undefined, digits = 2, locale: Locale = 'zh-CN'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${fixed(Math.abs(value), digits, locale)}`;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

// Dates in the snapshot are calendar dates (YYYY-MM-DD) or months (YYYY-MM); never shift them by time zone.
const pad2 = (n: number) => String(n).padStart(2, '0');

export function fmtDate(isoDate: string | null | undefined, locale: Locale = 'zh-CN'): string {
  if (!isoDate) return DASH;
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m) return isoDate;
  if (locale === 'pt-BR') return d ? `${pad2(d)}/${pad2(m)}/${y}` : `${pad2(m)}/${y}`;
  if (!d) return `${y}年${m}月`;
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? '';
  return `${y}年${m}月${d}日 ${weekday}`;
}

export function fmtShortDate(isoDate: string | null | undefined, locale: Locale = 'zh-CN'): string {
  if (!isoDate) return DASH;
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m) return isoDate;
  if (locale === 'pt-BR') return d ? `${pad2(d)}/${pad2(m)}` : `${pad2(m)}/${y}`;
  return d ? `${m}月${d}日` : `${y}年${m}月`;
}

export function fmtPeriod(period: string | null | undefined, locale: Locale = 'zh-CN'): string {
  if (!period) return DASH;
  return /^\d{4}-\d{2}$/.test(period) ? fmtDate(period, locale) : period;
}

const saoPauloParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// São Paulo wall-clock time as "2026-12-04 03:53"; callers label the zone once, in a header.
export function fmtSaoPaulo(instant: string | number | null | undefined): string {
  if (instant === null || instant === undefined) return DASH;
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return DASH;
  const part = Object.fromEntries(saoPauloParts.formatToParts(date).map(p => [p.type, p.value]));
  return `${part['year']}-${part['month']}-${part['day']} ${part['hour']}:${part['minute']}`;
}

export function fmtBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}
