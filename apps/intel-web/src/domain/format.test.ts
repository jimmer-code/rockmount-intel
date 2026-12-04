import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fmtCompact, fmtDate, fmtShortDate } from './format.ts';

describe('fmtCompact', () => {
  it('keeps 万 / 亿 for Chinese readers by default', () => {
    assert.equal(fmtCompact(203_080_756), '2.03 亿');
    assert.equal(fmtCompact(45_000), '4.5 万');
    assert.equal(fmtCompact(1_234), '1,234');
  });

  it('uses mil / mi / bi with comma decimals in pt-BR', () => {
    assert.equal(fmtCompact(1_250_000_000, 'pt-BR'), '1,25 bi');
    assert.equal(fmtCompact(203_080_756, 'pt-BR'), '203 mi');
    assert.equal(fmtCompact(4_500_000, 'pt-BR'), '4,5 mi');
    assert.equal(fmtCompact(45_000, 'pt-BR'), '45,0 mil');
    assert.equal(fmtCompact(450_000, 'pt-BR'), '450 mil');
    assert.equal(fmtCompact(1_234, 'pt-BR'), '1.234');
    assert.equal(fmtCompact(null, 'pt-BR'), '—');
  });
});

describe('fmtDate', () => {
  it('reads 年月日 by default and dd/mm/yyyy in pt-BR', () => {
    assert.equal(fmtDate('2026-11-27'), '2026年11月27日 周五');
    assert.equal(fmtDate('2026-11-27', 'pt-BR'), '27/11/2026');
    assert.equal(fmtDate('2026-03', 'pt-BR'), '03/2026');
    assert.equal(fmtShortDate('2026-03-08', 'pt-BR'), '08/03');
    assert.equal(fmtShortDate('2026-03-08'), '3月8日');
  });
});
