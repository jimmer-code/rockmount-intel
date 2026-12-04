// Readings of the Brazil reference slice (taxes, platform fees, SP-warehouse freight, retail calendar).
import type { BrazilRetailCalendarEntry, BrazilStateFreightReferenceRow, BrazilUfCode, GoodsOrigin } from '../data/contract.ts';

export const STATE_INTERNAL_ICMS_PCT: Record<BrazilUfCode, number> = {
  AC: 19,
  AL: 20.5,
  AP: 18,
  AM: 20,
  BA: 20.5,
  CE: 20,
  DF: 20,
  ES: 17,
  GO: 19,
  MA: 23,
  MT: 17,
  MS: 17,
  MG: 18,
  PA: 19,
  PB: 20,
  PR: 19.5,
  PE: 20.5,
  PI: 22.5,
  RJ: 20,
  RN: 20,
  RS: 17,
  RO: 19.5,
  RR: 20,
  SC: 17,
  SP: 18,
  SE: 19,
  TO: 20,
};

// Remessa Conforme (RTS / Convênio ICMS 81/2023) import ICMS rate by destination UF.
// Source: Comsefaz (2025-12) + PA Decreto 4.829/2025 (19% from 2026-01-01).
// Distinct from STATE_INTERNAL_ICMS_PCT (e.g., SP/RJ/MG remain 17%, AC/SE are 20%).
export const REMESSA_CONFORME_ICMS_PCT: Record<BrazilUfCode, number> = {
  AC: 20,
  AL: 20,
  AP: 18,
  AM: 17,
  BA: 20,
  CE: 20,
  DF: 17,
  ES: 17,
  GO: 17,
  MA: 17,
  MT: 17,
  MS: 17,
  MG: 17,
  PA: 19,
  PB: 20,
  PR: 17,
  PE: 17,
  PI: 20,
  RJ: 17,
  RN: 20,
  RS: 17,
  RO: 17,
  RR: 20,
  SC: 17,
  SP: 17,
  SE: 20,
  TO: 17,
};

export function getRemessaIcmsPct(uf: BrazilUfCode): number {
  return REMESSA_CONFORME_ICMS_PCT[uf];
}

const SOUTH_SOUTHEAST_ICMS_UFS = new Set<BrazilUfCode>(['SP', 'RJ', 'MG', 'PR', 'SC', 'RS']);

export function getInterstateIcmsPct(originUf: BrazilUfCode, destUf: BrazilUfCode, goodsOrigin: GoodsOrigin = 'domestic'): 4 | 7 | 12 | null {
  if (originUf === destUf) return null;
  if (goodsOrigin === 'imported') return 4;
  if (SOUTH_SOUTHEAST_ICMS_UFS.has(originUf)) return SOUTH_SOUTHEAST_ICMS_UFS.has(destUf) ? 12 : 7;
  return 12;
}

export function computeDifalPct(originUf: BrazilUfCode, destUf: BrazilUfCode, goodsOrigin: GoodsOrigin = 'domestic'): number {
  const interstatePct = getInterstateIcmsPct(originUf, destUf, goodsOrigin);
  return interstatePct === null ? 0 : Math.max(0, STATE_INTERNAL_ICMS_PCT[destUf] - interstatePct);
}

// DIFAL a local CNPJ seller in SP owes on an interstate sale: destination internal ICMS minus the
// interstate rate. Sales inside SP pay internal ICMS only, so there is no differential.
export function difalPct(row: BrazilStateFreightReferenceRow): number | null {
  return row.interstateIcmsFromSpPct === null ? null : row.internalIcmsPct - row.interstateIcmsFromSpPct;
}

const DAY_MS = 86_400_000;

function utcDay(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return Date.UTC(y!, (m ?? 1) - 1, d ?? 1) / DAY_MS;
}

export type MilestonePhase = 'past' | 'prep_closed' | 'prep_open';

export interface CalendarMilestone {
  entry: BrazilRetailCalendarEntry;
  label: string;
  targetDate: string;
  targetCutoffDate: string;
  // Day of year (0-based) of the milestone and of its sea-freight cutoff; a cutoff in the previous
  // year is negative.
  day: number;
  cutoffDay: number;
  daysToDate: number;
  daysToCutoff: number;
  phase: MilestonePhase;
}

function subtractDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function buildCalendarTimeline(
  entries: readonly BrazilRetailCalendarEntry[],
  today: string,
  cutoffDateFor: (entry: BrazilRetailCalendarEntry, targetDate: string) => string,
): CalendarMilestone[] {
  const now = utcDay(today);
  return entries
    .map(entry => {
      const targetDate = entry.nextDate ?? entry.date2026;
      const targetCutoffDate = cutoffDateFor(entry, targetDate);
      const yearStart = utcDay(`${targetDate.slice(0, 4)}-01-01`);
      const date = utcDay(targetDate);
      const cutoff = utcDay(targetCutoffDate);
      const daysToDate = date - now;
      const daysToCutoff = cutoff - now;
      return {
        entry,
        label: entry.labelZh.replace(/（.*?）|\s*\d{2}-\d{2}$/g, '').trim(),
        targetDate,
        targetCutoffDate,
        day: date - yearStart,
        cutoffDay: cutoff - yearStart,
        daysToDate,
        daysToCutoff,
        phase: daysToDate < 0 ? 'past' : daysToCutoff < 0 ? 'prep_closed' : 'prep_open',
      } satisfies CalendarMilestone;
    })
    .sort((a, b) => a.day - b.day);
}

// Places each milestone on the calendar year and computes countdown against its next upcoming occurrence
// (rolling to nextDate when the current-year occurrence has already passed).
export function calendarTimeline(entries: readonly BrazilRetailCalendarEntry[], today: string): CalendarMilestone[] {
  return buildCalendarTimeline(entries, today, entry => entry.nextSeaFreightPrepCutoffDate ?? entry.seaFreightPrepCutoffDate);
}

export function calendarTimelineWithLeadDays(
  entries: readonly BrazilRetailCalendarEntry[],
  today: string,
  leadDays: number,
): CalendarMilestone[] {
  const days = Number.isFinite(leadDays) ? Math.max(0, leadDays) : 0;
  return buildCalendarTimeline(entries, today, (_entry, targetDate) => subtractDays(targetDate, days));
}

export function dayOfYear(isoDate: string): number {
  return utcDay(isoDate) - utcDay(`${isoDate.slice(0, 4)}-01-01`);
}

export function milestonesFor(conceptKey: string, timeline: readonly CalendarMilestone[]): CalendarMilestone[] {
  return timeline.filter(m => m.entry.peakCategories.includes(conceptKey));
}
