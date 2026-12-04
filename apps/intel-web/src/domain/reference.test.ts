import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BrazilRetailCalendarEntry, BrazilStateFreightReferenceRow, BrazilUfCode } from '../data/contract.ts';
import {
  STATE_INTERNAL_ICMS_PCT,
  calendarTimeline,
  calendarTimelineWithLeadDays,
  computeDifalPct,
  dayOfYear,
  difalPct,
  getInterstateIcmsPct,
  milestonesFor,
} from './reference.ts';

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

const UFS = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO',
  'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI',
  'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
] as const satisfies readonly BrazilUfCode[];

const EXPECTED_INTERNAL_ICMS: Record<BrazilUfCode, number> = {
  AC: 19, AL: 20.5, AP: 18, AM: 20, BA: 20.5, CE: 20, DF: 20, ES: 17, GO: 19,
  MA: 23, MT: 17, MS: 17, MG: 18, PA: 19, PB: 20, PR: 19.5, PE: 20.5, PI: 22.5,
  RJ: 20, RN: 20, RS: 17, RO: 19.5, RR: 20, SC: 17, SP: 18, SE: 19, TO: 20,
};

const SOUTH_SOUTHEAST = new Set<BrazilUfCode>(['SP', 'RJ', 'MG', 'PR', 'SC', 'RS']);

describe('difalPct', () => {
  it('is destination internal ICMS minus the interstate rate from SP, and null inside SP', () => {
    assert.equal(difalPct(freight('AC', 7, 19)), 12);
    assert.equal(difalPct(freight('RJ', 12, 20)), 8);
    assert.equal(difalPct(freight('SP', null, 18)), null);
  });
});

describe('27x27 ICMS and DIFAL reference', () => {
  it('matches the exact internal ICMS modal rate for every one of the 27 federative units', () => {
    assert.deepEqual(Object.keys(STATE_INTERNAL_ICMS_PCT).sort(), [...UFS].sort());
    for (const uf of UFS) assert.equal(STATE_INTERNAL_ICMS_PCT[uf], EXPECTED_INTERNAL_ICMS[uf], uf);
  });

  it('covers the whole 27x27 matrix with same-state null, imported 4%, and domestic 7%/12% rules', () => {
    for (const origin of UFS) {
      for (const dest of UFS) {
        assert.equal(getInterstateIcmsPct(origin, dest, 'imported'), origin === dest ? null : 4, `${origin}->${dest} imported`);
        const expectedDomestic = origin === dest ? null : SOUTH_SOUTHEAST.has(origin) ? (SOUTH_SOUTHEAST.has(dest) ? 12 : 7) : 12;
        assert.equal(getInterstateIcmsPct(origin, dest, 'domestic'), expectedDomestic, `${origin}->${dest} domestic`);
        assert.equal(getInterstateIcmsPct(origin, dest), expectedDomestic, `${origin}->${dest} default`);
      }
    }
  });

  it('uses 7% from the South/Southeast group into ES and other outside states, but 12% inside the group', () => {
    assert.equal(getInterstateIcmsPct('SP', 'ES'), 7);
    assert.equal(getInterstateIcmsPct('PR', 'MA'), 7);
    assert.equal(getInterstateIcmsPct('SC', 'SP'), 12);
    assert.equal(getInterstateIcmsPct('ES', 'SP'), 12);
    assert.equal(getInterstateIcmsPct('BA', 'RJ'), 12);
  });

  it('computes non-negative DIFAL as destination internal ICMS minus the interstate rate', () => {
    assert.equal(computeDifalPct('SP', 'SP'), 0);
    assert.equal(computeDifalPct('SP', 'RJ', 'domestic'), 8);
    assert.equal(computeDifalPct('SP', 'RJ', 'imported'), 16);
    assert.equal(computeDifalPct('SP', 'MA', 'imported'), 19);
    assert.equal(computeDifalPct('SC', 'SP', 'domestic'), 6);
    assert.equal(computeDifalPct('MA', 'RS', 'domestic'), 5);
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

describe('calendarTimelineWithLeadDays', () => {
  it('recomputes the cutoff from the target date for sea, air, and local lead times', () => {
    const christmas = CALENDAR.find(m => m.key === 'christmas')!;
    assert.equal(calendarTimelineWithLeadDays([christmas], '2026-12-04', 80)[0]!.targetCutoffDate, '2026-10-06');
    assert.equal(calendarTimelineWithLeadDays([christmas], '2026-12-04', 50)[0]!.targetCutoffDate, '2026-11-05');
    assert.equal(calendarTimelineWithLeadDays([christmas], '2026-12-04', 15)[0]!.targetCutoffDate, '2026-12-10');
    assert.equal(calendarTimelineWithLeadDays([christmas], '2026-12-04', 7)[0]!.targetCutoffDate, '2026-12-18');
  });

  it('updates countdowns, day-of-year position, and prep phase for the chosen lead time', () => {
    const christmas = CALENDAR.find(m => m.key === 'christmas')!;
    const air = calendarTimelineWithLeadDays([christmas], '2026-12-04', 15)[0]!;
    assert.equal(air.daysToCutoff, 6);
    assert.equal(air.phase, 'prep_open');
    assert.equal(air.cutoffDay, dayOfYear('2026-12-10'));

    const sea = calendarTimelineWithLeadDays([christmas], '2026-12-04', 80)[0]!;
    assert.equal(sea.daysToCutoff, -59);
    assert.equal(sea.phase, 'prep_closed');
  });
});
