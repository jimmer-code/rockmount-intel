import { useMemo, useRef, useState } from 'react';
import type { BrazilStateFreightReferenceRow, GeoStateRow } from '../../data/contract.ts';
import { fmtCompact, fmtNumber } from '../../domain/format.ts';
import { BRAZIL_STATE_SHAPES, BRAZIL_VIEWBOX } from '../../geo/brazil-states.ts';

export interface MapState extends GeoStateRow {
  freight: BrazilStateFreightReferenceRow | null;
}

export type MetricKey = 'income' | 'population' | 'pool' | 'freight' | 'transit' | 'icms';

interface MetricDef {
  label: string;
  unit: string;
  // Cost metrics read in the signal hue: a darker state is a more expensive one.
  tone: 'accent' | 'signal';
  value: (s: MapState) => number | null;
  format: (v: number | null) => string;
}

export const METRICS: Record<MetricKey, MetricDef> = {
  income: { label: '人均月收入', unit: 'R$ / 月', tone: 'accent', value: s => s.avgIncomeBrl, format: v => (v === null ? '—' : `R$ ${fmtNumber(v)}`) },
  population: { label: '人口', unit: '人', tone: 'accent', value: s => s.population, format: v => fmtCompact(v) },
  pool: {
    label: '月度收入池',
    unit: 'R$ / 月',
    tone: 'accent',
    value: s => (s.geoAddressablePool === null ? null : 10 ** s.geoAddressablePool),
    format: v => (v === null ? '—' : `R$ ${fmtCompact(v)}`),
  },
  freight: {
    label: '运费系数',
    unit: 'SP = 1.00',
    tone: 'signal',
    value: s => s.freight?.relativeFreightMultiplier ?? null,
    format: v => (v === null ? '—' : `×${fmtNumber(v, 2)}`),
  },
  transit: {
    label: '时效',
    unit: '天，自 SP',
    tone: 'signal',
    value: s => (s.freight ? (s.freight.typicalTransitDaysMin + s.freight.typicalTransitDaysMax) / 2 : null),
    format: v => (v === null ? '—' : `${fmtNumber(v, 1)} 天`),
  },
  icms: {
    label: '州内 ICMS',
    unit: '%',
    tone: 'signal',
    value: s => s.freight?.internalIcmsPct ?? null,
    format: v => (v === null ? '—' : `${fmtNumber(v, 1)}%`),
  },
};

const CLASS_STRENGTH = [14, 32, 50, 70, 90];

export function classFill(index: number, tone: MetricDef['tone'] = 'accent'): string {
  const low = tone === 'accent' ? 'var(--seq-low)' : 'var(--seq-low-signal)';
  return `color-mix(in oklab, var(--${tone}) ${CLASS_STRENGTH[index] ?? 0}%, ${low})`;
}

// Quintile classes by rank, so the 27 states spread evenly over five steps of one hue.
// Ties share the class of their first member, so equal values never get different fills.
export function useClasses(states: readonly MapState[], metric: MetricKey) {
  return useMemo(() => {
    const ranked = states
      .map(s => ({ code: s.stateCode, value: METRICS[metric].value(s) }))
      .filter((r): r is { code: string; value: number } => r.value !== null)
      .sort((a, b) => a.value - b.value);
    const classOf = new Map<string, number>();
    const breaks: Array<{ min: number; max: number }> = [];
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
      <svg viewBox={BRAZIL_VIEWBOX} role="group" aria-label={`巴西 27 个联邦单位${def.label}分级地图`}>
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
              aria-label={`${state?.stateName ?? shape.stateCode}（${shape.stateCode}）${def.label} ${state ? def.format(def.value(state)) : '无数据'}`}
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
              className={`map__label ${k >= 3 ? 'map__label--on' : ''} ${shape.stateCode === selected ? 'map__label--sel' : ''}`}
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
            {def.label} {def.format(def.value(tipState))}
          </span>
          <span className="num muted">收入 #{tipState.incomeRank} / 27</span>
        </div>
      ) : null}
    </div>
  );
}
