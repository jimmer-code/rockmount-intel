import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BrazilRetailCalendarEntry, BrazilStateFreightReferenceRow } from '../data/contract.ts';
import { calendarTimeline, dayOfYear, difalPct, milestonesFor } from './reference.ts';

const freight = (stateCode: string, interstate: 7 | 12 | null, internal: number): BrazilStateFreightReferenceRow => ({
  stateCode, stateName: stateCode, macroRegion: 'Norte', relativeFreightMultiplier: 1, typicalTransitDaysMin: 1,
  typicalTransitDaysMax: 2, interstateIcmsFromSpPct: interstate, internalIcmsPct: internal,
});

const milestone = (key: string, labelZh: string, date2026: string, cutoff: string, peakCategories: string[]): BrazilRetailCalendarEntry => ({
  key, labelZh, labelPt: key, month: Number(date2026.slice(5, 7)), day: null, dateRule: '', date2026, peakCategories,
  seaFreightPrepCutoffDays: 50, seaFreightPrepCutoffDate: cutoff, prepReminderZh: '',
});

// Real rows from the 2026-12-04 reference slice.
const CALENDAR = [
  milestone('christmas', '圣诞节 12-25', '2026-12-25', '2026-11-05', ['toys_leisure', 'fragrance_body']),
  milestone('carnaval', '狂欢节', '2026-02-17', '2025-12-29', ['womens_apparel', 'fragrance_body']),
  milestone('mothers_day', '母亲节（5月第2个周日）', '2026-05-10', '2026-03-21', ['skincare_serum']),
];

describe('difalPct', () => {
  it('is destination internal ICMS minus the interstate rate from SP, and null inside SP', () => {
    assert.equal(difalPct(freight('AC', 7, 19)), 12);
    assert.equal(difalPct(freight('RJ', 12, 20)), 8);
    assert.equal(difalPct(freight('SP', null, 18)), null);
  });
});

describe('calendarTimeline', () => {
  const timeline = calendarTimeline(CALENDAR, '2026-12-04');

  it('orders milestones through the year and strips date rules from labels', () => {
    assert.deepEqual(timeline.map(m => m.label), ['狂欢节', '母亲节', '圣诞节']);
    assert.equal(timeline[0]!.cutoffDay, -3, 'a cutoff in the previous year sits before day 0');
  });

  it('says whether today is past a milestone, inside its sea-freight window, or still before the cutoff', () => {
    const christmas = timeline.find(m => m.entry.key === 'christmas')!;
    assert.equal(christmas.daysToDate, 21);
    assert.equal(christmas.daysToCutoff, -29);
    assert.equal(christmas.phase, 'prep_closed');
    assert.equal(timeline.find(m => m.entry.key === 'carnaval')!.phase, 'past');
    assert.equal(calendarTimeline(CALENDAR, '2026-10-01').find(m => m.entry.key === 'christmas')!.phase, 'prep_open');
  });

  it('finds the milestones a concept peaks in', () => {
    assert.deepEqual(milestonesFor('fragrance_body', timeline).map(m => m.entry.key), ['carnaval', 'christmas']);
    assert.deepEqual(milestonesFor('hair_care', timeline), []);
  });

  it('counts day of year from zero', () => {
    assert.equal(dayOfYear('2026-01-01'), 0);
    assert.equal(dayOfYear('2026-12-04'), 337);
  });
});
