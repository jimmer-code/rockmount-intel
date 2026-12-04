import { useState } from 'react';
import type { FactorDefinition, OpportunityBoardEntry } from '../../data/contract.ts';
import { fmtNumber, fmtSigned } from '../../domain/format.ts';
import { coverage } from '../../domain/opportunity.ts';
import { DivBar } from '../../ui/primitives.tsx';

// Diverging fill for a z-score: green above zero, urucum below, neutral at zero; saturates at |z| = 2.
export function zFill(z: number): string {
  const strength = Math.min(1, Math.abs(z) / 2) * 88;
  return `color-mix(in oklab, var(--${z >= 0 ? 'accent' : 'signal'}) ${strength.toFixed(0)}%, var(--neutral-cell))`;
}

export function zInk(z: number): string {
  return Math.abs(z) >= 1.15 ? 'var(--on-strong)' : 'var(--ink)';
}

export function WeightRibbon({ factors }: { factors: readonly FactorDefinition[] }) {
  const total = factors.reduce((sum, f) => sum + Math.abs(f.weight ?? 0), 0) || 1;
  return (
    <div className="ribbon" aria-label="因子权重">
      {factors.map(f => (
        <div
          key={f.factorName}
          className={`ribbon__seg ${(f.weight ?? 0) < 0 ? 'ribbon__seg--neg' : ''}`}
          style={{ flexGrow: Math.abs(f.weight ?? 0) / total }}
        >
          <span className="ribbon__weight fig">{fmtSigned(f.weight, 2)}</span>
          <span className="ribbon__name">{f.titleZh}</span>
        </div>
      ))}
    </div>
  );
}

interface CellTip {
  conceptKey: string;
  factorName: string;
}

export function FactorMatrix({
  board,
  factors,
  onOpen,
}: {
  board: readonly OpportunityBoardEntry[];
  factors: readonly FactorDefinition[];
  onOpen: (conceptKey: string) => void;
}) {
  const [tip, setTip] = useState<CellTip | null>(null);
  const maxScore = Math.max(...board.map(e => Math.abs(e.compositeScore)), 0.5);
  const unobserved = new Set(factors.filter(f => !board.some(e => e.breakdown[f.factorName]?.present)).map(f => f.factorName));
  return (
    <div className="matrix-scroll">
      <table className="matrix">
        <caption className="visually-hidden">综合机会分与各计分因子的 z 分矩阵，缺失因子以斜线标出</caption>
        <thead>
          <tr>
            <th className="matrix__rank">#</th>
            <th className="matrix__concept">品类</th>
            <th className="matrix__score">综合分</th>
            <th className="matrix__cov">覆盖</th>
            {factors.map(f => (
              <th key={f.factorName} className="matrix__factor">
                <span>{f.titleZh}</span>
                <span className="num muted">
                  {fmtSigned(f.weight, 2)}
                  {unobserved.has(f.factorName) ? ' · 无观测' : ''}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {board.map((entry, i) => {
            const { present, total } = coverage(entry, factors);
            return (
              <tr key={entry.conceptKey} onClick={() => onOpen(entry.conceptKey)} data-tier={entry.confidenceTier ?? 'high'}>
                <td className="matrix__rank num">{i + 1}</td>
                <th scope="row" className="matrix__concept">
                  <button type="button" onClick={() => onOpen(entry.conceptKey)}>
                    <span className="matrix__zh">{entry.labelZh}</span>
                    <span className="muted">{entry.label}</span>
                  </button>
                </th>
                <td className="matrix__score">
                  <DivBar value={entry.compositeScore} max={maxScore} />
                  <span className="num">{fmtSigned(entry.compositeScore)}</span>
                </td>
                <td className="matrix__cov">
                  <span className="cov-dots" aria-label={`${present} / ${total} 个因子在场`}>
                    {Array.from({ length: total }, (_, k) => (
                      <i key={k} data-on={k < present} />
                    ))}
                  </span>
                  <span className={`tier-tag tier-tag--${entry.confidenceTier ?? 'high'}`}>{entry.confidenceTier === 'low' ? '低' : '高'}</span>
                </td>
                {factors.map(f => {
                  const cell = entry.breakdown[f.factorName];
                  const open = tip?.conceptKey === entry.conceptKey && tip.factorName === f.factorName;
                  if (!cell?.present || cell.zscore === null) {
                    return (
                      <td key={f.factorName} className="cell cell--missing">
                        <span className="visually-hidden">缺失</span>
                      </td>
                    );
                  }
                  return (
                    <td
                      key={f.factorName}
                      className="cell"
                      style={{ background: zFill(cell.zscore), color: zInk(cell.zscore) }}
                      onMouseEnter={() => setTip({ conceptKey: entry.conceptKey, factorName: f.factorName })}
                      onMouseLeave={() => setTip(null)}
                    >
                      <span className="num">{fmtSigned(cell.zscore)}</span>
                      {open ? (
                        <span className="cell-tip" role="tooltip">
                          <b>{f.titleZh}</b>
                          <span>原始值 {fmtNumber(cell.rawValue, 3)}</span>
                          <span>z {fmtSigned(cell.zscore, 3)} · 分位 {fmtNumber(cell.rankPct, 1)}%</span>
                          <span>贡献 {fmtSigned(cell.contribution, 3)}</span>
                        </span>
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
