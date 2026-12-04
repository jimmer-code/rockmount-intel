import { useState, type KeyboardEvent } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { useWidth } from './primitives.tsx';

export interface LinePoint {
  label: string;
  value: number;
}

const PAD = { top: 18, right: 56, bottom: 24, left: 8 };

// One series over time: hairline grid, 2px line over a 10% wash, the latest value labelled at the
// end, the high and low marked, and a crosshair readout on hover or arrow keys.
export function LineChart({
  points,
  format,
  height = 200,
  label,
}: {
  points: readonly LinePoint[];
  format: (value: number) => string;
  height?: number;
  label: string;
}) {
  const { t } = useI18n();
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  if (points.length < 2) return null;

  const values = points.map(p => p.value);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || Math.abs(hi) || 1;
  const y0 = lo - span * 0.12;
  const y1 = hi + span * 0.12;
  const plotW = Math.max(40, width - PAD.left - PAD.right);
  const plotH = height - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (i / (points.length - 1)) * plotW;
  const y = (v: number) => PAD.top + (1 - (v - y0) / (y1 - y0)) * plotH;
  const ticks = [lo, (lo + hi) / 2, hi];
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const area = `${x(0).toFixed(1)},${(PAD.top + plotH).toFixed(1)} ${line} ${x(points.length - 1).toFixed(1)},${(PAD.top + plotH).toFixed(1)}`;
  const last = points.length - 1;
  const hiIdx = values.indexOf(hi);
  const loIdx = values.indexOf(lo);
  const xLabels = [0, Math.floor(last / 2), last];

  const pick = (clientX: number, rect: DOMRect) => {
    const i = Math.round(((clientX - rect.left - PAD.left) / plotW) * last);
    setActive(Math.max(0, Math.min(last, i)));
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    setActive(i => Math.max(0, Math.min(last, (i ?? last) + (event.key === 'ArrowLeft' ? -1 : 1))));
  };
  const a = active === null ? null : points[active]!;

  return (
    <div className="line-chart" ref={ref}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={t('chart.aria', {
          label,
          from: `${points[0]!.label} ${format(points[0]!.value)}`,
          to: `${points[last]!.label} ${format(points[last]!.value)}`,
          high: format(hi),
          low: format(lo),
        })}
        tabIndex={0}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
        onPointerMove={event => pick(event.clientX, event.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setActive(null)}
      >
        {ticks.map(t => (
          <g key={t}>
            <line x1={PAD.left} x2={PAD.left + plotW} y1={y(t)} y2={y(t)} className="grid-line" />
            <text x={PAD.left + plotW + 8} y={y(t) + 4} className="axis-text">
              {format(t)}
            </text>
          </g>
        ))}
        {xLabels.map((i, k) => (
          <text key={i} x={x(i)} y={height - 6} className="axis-text" textAnchor={k === 0 ? 'start' : k === 2 ? 'end' : 'middle'}>
            {points[i]!.label}
          </text>
        ))}
        <polygon points={area} className="line-chart__area" />
        <polyline points={line} className="line-chart__line" />
        {hiIdx !== last ? (
          <g className="line-chart__extreme">
            <circle cx={x(hiIdx)} cy={y(hi)} r="3" />
            <text x={x(hiIdx)} y={y(hi) - 8} textAnchor="middle">
              {t('chart.high')} {format(hi)}
            </text>
          </g>
        ) : null}
        {loIdx !== last ? (
          <g className="line-chart__extreme">
            <circle cx={x(loIdx)} cy={y(lo)} r="3" />
            <text x={x(loIdx)} y={y(lo) + 16} textAnchor="middle">
              {t('chart.low')} {format(lo)}
            </text>
          </g>
        ) : null}
        <circle cx={x(last)} cy={y(points[last]!.value)} r="4.5" className="line-chart__end" />
        {a && active !== null ? (
          <g className="line-chart__cross">
            <line x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + plotH} />
            <circle cx={x(active)} cy={y(a.value)} r="4.5" />
          </g>
        ) : null}
      </svg>
      {a && active !== null ? (
        <div className="chart-tip line-chart__tip" style={{ left: Math.min(x(active), width - 140), top: 0 }}>
          <span className="mono">{a.label}</span>
          <b className="num">{format(a.value)}</b>
        </div>
      ) : null}
    </div>
  );
}
