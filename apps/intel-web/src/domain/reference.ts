// Readings of the Brazil reference slice (taxes, platform fees, SP-warehouse freight, retail calendar).
import type { BrazilRetailCalendarEntry, BrazilStateFreightReferenceRow } from '../data/contract.ts';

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

// Places each milestone on the calendar year and computes countdown against its next upcoming occurrence
// (rolling to nextDate when the current-year occurrence has already passed).
export function calendarTimeline(entries: readonly BrazilRetailCalendarEntry[], today: string): CalendarMilestone[] {
  const now = utcDay(today);
  return entries
    .map(entry => {
      const targetDate = entry.nextDate ?? entry.date2026;
      const targetCutoffDate = entry.nextSeaFreightPrepCutoffDate ?? entry.seaFreightPrepCutoffDate;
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

export function dayOfYear(isoDate: string): number {
  return utcDay(isoDate) - utcDay(`${isoDate.slice(0, 4)}-01-01`);
}

export function milestonesFor(conceptKey: string, timeline: readonly CalendarMilestone[]): CalendarMilestone[] {
  return timeline.filter(m => m.entry.peakCategories.includes(conceptKey));
}
