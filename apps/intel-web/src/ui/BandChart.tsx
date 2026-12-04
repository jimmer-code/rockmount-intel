import { useState } from 'react';
import type { PriceBandStats } from '../data/contract.ts';
import { fmtBrl } from '../domain/format.ts';
import { logScale } from '../domain/priceBand.ts';
import { useWidth } from './primitives.tsx';

export interface BandRow {
  key: string;
  label: string;
  band: PriceBandStats;
  strong?: boolean;
}

export interface BandMarker {
  key: string;
  value: number;
  label: string;
  tone: 'ink' | 'signal' | 'accent';
}

const ROW_H = 34;
const TOP = 26;
const BOTTOM = 26;
const LANE_H = 14;

// Rough rendered width of a 10.5px label: CJK glyphs are about twice as wide as Latin ones.
function labelWidth(text: string): number {
  return [...text].reduce((w, ch) => w + ((ch.codePointAt(0) ?? 0) > 0x2e80 ? 10.5 : 6.4), 0);
}

// Marker labels that would print over each other step up into a new lane instead.
function placeMarkers(markers: readonly BandMarker[], at: (value: number) => number, width: number) {
  const laneEnds: number[] = [];
  const placed = [...markers]
    .sort((a, b) => a.value - b.value)
    .map(marker => {
      const px = at(marker.value);
      const half = labelWidth(marker.label) / 2;
      const labelX = Math.min(Math.max(px, half), width - half);
      let lane = laneEnds.findIndex(end => labelX - half > end + 8);
      if (lane === -1) lane = laneEnds.length;
      laneEnds[lane] = labelX + half;
      return { marker, px, labelX, lane };
    });
  return { placed, lanes: Math.max(1, laneEnds.length) };
}

// Box-and-whisker price bands on a shared log axis: whiskers min–max, box p25–p75, tick median.
export function BandChart({ rows, markers = [] }: { rows: BandRow[]; markers?: BandMarker[] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<string | null>(null);
  const labelW = width < 480 ? 112 : 124;
  const right = 16;
  const values = rows.flatMap(r => [r.band.minBrl, r.band.maxBrl]).concat(markers.map(m => m.value));
  const x = logScale(values, [labelW, Math.max(labelW + 40, width - right)]);
  const { placed, lanes } = placeMarkers(markers, x, width);
  const top = TOP + (lanes - 1) * LANE_H;
  const height = top + rows.length * ROW_H + BOTTOM;
  const hovered = rows.find(r => r.key === hover);

  return (
    <div className="band-chart" ref={ref}>
      <svg width={width} height={height} role="img" aria-label="价格带分布（对数轴，BRL）">
        {x.ticks.map(t => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={top - 6} y2={height - BOTTOM + 4} stroke="var(--rule-soft)" />
            <text x={x(t)} y={height - 8} textAnchor="middle" className="axis-text">
              {t}
            </text>
          </g>
        ))}
        <text x={labelW} y={height - 8} textAnchor="end" className="axis-text" dx="-8">
          R$
        </text>
        {rows.map((row, i) => {
          const cy = top + i * ROW_H + ROW_H / 2;
          const b = row.band;
          const single = b.minBrl === b.maxBrl;
          return (
            <g
              key={row.key}
              className="band-row"
              data-active={hover === row.key}
              onMouseEnter={() => setHover(row.key)}
              onMouseLeave={() => setHover(null)}
            >
              <rect x={0} y={cy - ROW_H / 2} width={width} height={ROW_H} fill="transparent" />
              <text x={0} y={cy + 4} className={row.strong ? 'band-label band-label--strong' : 'band-label'}>
                {row.label}
              </text>
              <text x={labelW - 8} y={cy + 4} textAnchor="end" className="axis-text">
                n={b.sampleCount}
              </text>
              <line x1={x(b.minBrl)} x2={x(b.maxBrl)} y1={cy} y2={cy} stroke="var(--ink-3)" strokeWidth="1.2" />
              <line x1={x(b.minBrl)} x2={x(b.minBrl)} y1={cy - 5} y2={cy + 5} stroke="var(--ink-3)" strokeWidth="1.2" />
              <line x1={x(b.maxBrl)} x2={x(b.maxBrl)} y1={cy - 5} y2={cy + 5} stroke="var(--ink-3)" strokeWidth="1.2" />
              {single ? (
                <circle cx={x(b.medianBrl)} cy={cy} r="5" fill={row.strong ? 'var(--ink)' : 'var(--ink-2)'} />
              ) : (
                <rect
                  x={x(b.p25Brl)}
                  y={cy - 8}
                  width={Math.max(3, x(b.p75Brl) - x(b.p25Brl))}
                  height={16}
                  rx="2"
                  fill={row.strong ? 'var(--ink)' : 'var(--paper-2)'}
                  stroke="var(--ink)"
                  strokeWidth="1"
                />
              )}
              {!single ? (
                <line
                  x1={x(b.medianBrl)}
                  x2={x(b.medianBrl)}
                  y1={cy - 9}
                  y2={cy + 9}
                  stroke={row.strong ? 'var(--paper)' : 'var(--ink)'}
                  strokeWidth="2"
                />
              ) : null}
            </g>
          );
        })}
        {placed.map(({ marker: m, px, labelX, lane }) => (
          <g key={m.key} className={`band-marker band-marker--${m.tone}`}>
            <line
              x1={px}
              x2={px}
              y1={top - 12 - lane * LANE_H}
              y2={height - BOTTOM + 2}
              strokeWidth="1.6"
              strokeDasharray={m.tone === 'signal' ? '4 3' : undefined}
            />
            <text x={labelX} y={top - 15 - lane * LANE_H} textAnchor="middle">
              {m.label}
            </text>
          </g>
        ))}
      </svg>
      {hovered ? (
        <div className="chart-tip" style={{ top: top + rows.indexOf(hovered) * ROW_H + ROW_H, left: labelW }}>
          <b>{hovered.label}</b> · 样本 {hovered.band.sampleCount}
          <span className="tip-grid">
            <span>最低</span>
            <span>{fmtBrl(hovered.band.minBrl)}</span>
            <span>P25</span>
            <span>{fmtBrl(hovered.band.p25Brl)}</span>
            <span>中位</span>
            <span>{fmtBrl(hovered.band.medianBrl)}</span>
            <span>P75</span>
            <span>{fmtBrl(hovered.band.p75Brl)}</span>
            <span>最高</span>
            <span>{fmtBrl(hovered.band.maxBrl)}</span>
          </span>
        </div>
      ) : null}
    </div>
  );
}

const PRICE_SOURCE_LABELS: Record<string, string> = {
  fastmoss: 'FastMoss',
  amazon_br: 'Amazon BR',
  buscape: 'Buscapé',
};

export function bandRows(band: { bySource: Record<string, PriceBandStats> } & PriceBandStats, overallLabel = '全源合并'): BandRow[] {
  const sources = Object.entries(band.bySource)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([source, stats]) => ({ key: source, label: PRICE_SOURCE_LABELS[source] ?? source, band: stats }));
  return sources.length > 1 ? [{ key: 'all', label: overallLabel, band, strong: true }, ...sources] : sources.map(s => ({ ...s, strong: true }));
}
