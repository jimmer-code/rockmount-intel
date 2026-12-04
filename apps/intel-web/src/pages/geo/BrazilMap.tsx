import { useMemo, useRef, useState } from 'react';
import type { BrazilStateFreightReferenceRow, GeoStateRow } from '../../data/contract.ts';
import { fmtBrl, fmtCompact, fmtNumber, fmtPct } from '../../domain/format.ts';
import { AD_EXCLUSION_MARGIN_PCT, type GeoStateProfitRow } from '../../domain/geoProfit.ts';
import { BRAZIL_STATE_SHAPES, BRAZIL_VIEWBOX } from '../../geo/brazil-states.ts';
import { useI18n, type I18nKey, type Locale } from '../../i18n/index.tsx';

export interface MapState extends GeoStateRow {
  freight: BrazilStateFreightReferenceRow | null;
  profit: GeoStateProfitRow | null;
}

export type MetricKey = 'profit' | 'income' | 'population' | 'freight' | 'transit' | 'icms';

interface MetricDef {
  label: I18nKey;
  // May carry {{origin}}: freight and transit are measured from the active warehouse.
  unit: I18nKey;
  // Cost metrics read in the signal hue: a darker state is a more expensive one. Profit reads by
  // health: loss red, thin amber, healthy green.
  tone: 'accent' | 'signal' | 'health';
  value: (s: MapState) => number | null;
  format: (v: number | null, locale: Locale) => string;
}

const days = (v: number, locale: Locale) => `${fmtNumber(v, 1, locale)} d`;

export const METRICS: Record<MetricKey, MetricDef> = {
  profit: {
    label: 'geo.metric.profit',
    unit: 'geo.unit.profit',
    tone: 'health',
    value: s => s.profit?.netProfitBrl ?? null,
    format: (v, locale) => fmtBrl(v, 2, locale),
  },
  income: {
    label: 'geo.metric.income',
    unit: 'geo.unit.income',
    tone: 'accent',
    value: s => s.avgIncomeBrl,
    format: (v, locale) => fmtBrl(v, 0, locale),
  },
  population: {
    label: 'geo.metric.population',
    unit: 'geo.unit.population',
    tone: 'accent',
    value: s => s.population,
    format: (v, locale) => fmtCompact(v, locale),
  },
  freight: {
    label: 'geo.metric.freight',
    unit: 'geo.unit.freight',
    tone: 'signal',
    value: s => s.profit?.estimatedFreightBrl ?? null,
    format: (v, locale) => fmtBrl(v, 2, locale),
  },
  transit: {
    label: 'geo.metric.transit',
    unit: 'geo.unit.transit',
    tone: 'signal',
    value: s => (s.profit ? (s.profit.transitDaysMin + s.profit.transitDaysMax) / 2 : null),
    format: (v, locale) => (v === null ? '—' : days(v, locale)),
  },
  icms: {
    label: 'geo.metric.icms',
    unit: 'geo.unit.icms',
    tone: 'signal',
    value: s => s.freight?.internalIcmsPct ?? null,
    format: (v, locale) => fmtPct(v, 1, locale),
  },
};

export const METRIC_ORDER: readonly MetricKey[] = ['profit', 'income', 'population', 'freight', 'transit', 'icms'];

const CLASS_STRENGTH = [14, 32, 50, 70, 90];

// Profit classes: 0 loss, 1 thin (< 5% margin), then three steps of healthy margin.
export const PROFIT_CLASSES: ReadonlyArray<{ key: I18nKey; fill: string }> = [
  { key: 'geo.legend.loss', fill: 'color-mix(in oklab, var(--error) 78%, var(--surface))' },
  { key: 'geo.legend.risk', fill: 'color-mix(in oklab, var(--partial) 62%, var(--surface))' },
  { key: 'geo.legend.healthy1', fill: 'color-mix(in oklab, var(--ok) 26%, var(--surface))' },
  { key: 'geo.legend.healthy2', fill: 'color-mix(in oklab, var(--ok) 52%, var(--surface))' },
  { key: 'geo.legend.healthy3', fill: 'color-mix(in oklab, var(--ok) 82%, var(--surface))' },
];

export function profitClass(row: GeoStateProfitRow): number {
  if (row.health === 'loss') return 0;
  const margin = row.netMarginPct ?? 0;
  if (row.health === 'risk' || margin < AD_EXCLUSION_MARGIN_PCT) return 1;
  return margin < 15 ? 2 : margin < 25 ? 3 : 4;
}

export function classFill(index: number, tone: MetricDef['tone'] = 'accent'): string {
  if (tone === 'health') return PROFIT_CLASSES[index]?.fill ?? 'var(--neutral-cell)';
  const low = tone === 'accent' ? 'var(--seq-low)' : 'var(--seq-low-signal)';
  return `color-mix(in oklab, var(--${tone}) ${CLASS_STRENGTH[index] ?? 0}%, ${low})`;
}

// Quintile classes by rank, so the 27 states spread evenly over five steps of one hue.
// Ties share the class of their first member, so equal values never get different fills.
// Profit skips the quintiles: its classes are fixed health bands, so a loss state is always red.
export function useClasses(states: readonly MapState[], metric: MetricKey) {
  return useMemo(() => {
    const classOf = new Map<string, number>();
    const breaks: Array<{ min: number; max: number }> = [];
    if (metric === 'profit') {
      for (const s of states) if (s.profit) classOf.set(s.stateCode, profitClass(s.profit));
      return { classOf, breaks };
    }
    const ranked = states
      .map(s => ({ code: s.stateCode, value: METRICS[metric].value(s) }))
      .filter((r): r is { code: string; value: number } => r.value !== null)
      .sort((a, b) => a.value - b.value);
    const first = new Map<number, number>();
    ranked.forEach((r, i) => {
      if (!first.has(r.value)) first.set(r.value, i);
      const k = Math.min(4, Math.floor((first.get(r.value)! / ranked.length) * 5));
      classOf.set(r.code, k);
      const b = breaks[k];
      breaks[k] = b ? { min: Math.min(b.min, r.value), max: Math.max(b.max, r.value) } : { min: r.value, max: r.value };
    });
    return { classOf, breaks };
  }, [states, metric]);
}

const LABEL_MIN_W = 46;
const LABEL_MIN_H = 34;

export function BrazilMap({
  states,
  metric,
  selected,
  highlight,
  onSelect,
  onHover,
}: {
  states: readonly MapState[];
  metric: MetricKey;
  selected: string;
  highlight: string | null;
  onSelect: (code: string) => void;
  onHover: (code: string | null) => void;
}) {
  const { locale, t } = useI18n();
  const wrap = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ code: string; x: number; y: number; flip: boolean } | null>(null);
  const byCode = useMemo(() => new Map(states.map(s => [s.stateCode, s])), [states]);
  const { classOf } = useClasses(states, metric);
  const def = METRICS[metric];
  const focusShape = BRAZIL_STATE_SHAPES.find(s => s.stateCode === selected);
  const hoverShape = highlight && highlight !== selected ? BRAZIL_STATE_SHAPES.find(s => s.stateCode === highlight) : undefined;
  const tipState = tip ? byCode.get(tip.code) : undefined;

  return (
    <div
      className="map"
      ref={wrap}
      onMouseLeave={() => {
        setTip(null);
        onHover(null);
      }}
    >
      <svg viewBox={BRAZIL_VIEWBOX} role="group" aria-label={t('geo.map.aria', { metric: t(def.label) })}>
        {BRAZIL_STATE_SHAPES.map(shape => {
          const state = byCode.get(shape.stateCode);
          const k = classOf.get(shape.stateCode);
          return (
            <path
              key={shape.stateCode}
              d={shape.d}
              className="map__state"
              fill={k === undefined ? 'url(#hatch)' : classFill(k, def.tone)}
              tabIndex={0}
              role="button"
              aria-pressed={selected === shape.stateCode}
              aria-label={`${state?.stateName ?? shape.stateCode} (${shape.stateCode}) · ${t(def.label)} ${state ? def.format(def.value(state), locale) : t('geo.map.noData')}`}
              onClick={() => onSelect(shape.stateCode)}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onSelect(shape.stateCode);
                }
              }}
              onFocus={() => onHover(shape.stateCode)}
              onBlur={() => onHover(null)}
              onPointerMove={event => {
                // Touch has no hover: a tap selects the state and the panel answers, so no floating tip.
                const rect = wrap.current?.getBoundingClientRect();
                if (!rect || event.pointerType !== 'mouse') return;
                const x = event.clientX - rect.left;
                setTip({ code: shape.stateCode, x, y: event.clientY - rect.top, flip: x > rect.width / 2 });
                if (highlight !== shape.stateCode) onHover(shape.stateCode);
              }}
            />
          );
        })}
        {hoverShape ? <path d={hoverShape.d} className="map__hover" /> : null}
        {focusShape ? <path d={focusShape.d} className="map__selected" /> : null}
        {BRAZIL_STATE_SHAPES.map(shape => {
          const big = shape.box[2] >= LABEL_MIN_W && shape.box[3] >= LABEL_MIN_H;
          if (!big && shape.stateCode !== selected) return null;
          const k = classOf.get(shape.stateCode) ?? 0;
          return (
            <text
              key={shape.stateCode}
              x={shape.cx}
              y={shape.cy}
              className={`map__label ${k >= 3 || (def.tone === 'health' && k === 0) ? 'map__label--on' : ''} ${shape.stateCode === selected ? 'map__label--sel' : ''}`}
              textAnchor="middle"
              dominantBaseline="central"
            >
              {shape.stateCode}
            </text>
          );
        })}
      </svg>
      {tip && tipState ? (
        <div className={`chart-tip map__tip ${tip.flip ? 'map__tip--flip' : ''}`} style={{ left: tip.x, top: tip.y }}>
          <b>{tipState.stateName}</b> <span className="mono muted">{tipState.stateCode}</span>
          <span className="num">
            {t(def.label)} {def.format(def.value(tipState), locale)}
          </span>
          {tipState.profit && metric === 'profit' ? (
            <span className="num muted">
              {t('geo.margin')} {fmtPct(tipState.profit.netMarginPct, 1, locale)}
            </span>
          ) : (
            <span className="num muted">{t('geo.map.incomeRank', { rank: tipState.incomeRank })}</span>
          )}
        </div>
      ) : null}
    </div>
  );
}
