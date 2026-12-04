import { useMemo } from 'react';
import { useOverlay } from '../../app/data.tsx';
import { Link } from '../../app/router.tsx';
import type { BrazilReferenceSnapshot, CatalogSnapshot, ComexNcmSeries, FactorsSnapshot, MacroSnapshot } from '../../data/contract.ts';
import { mergeConcepts } from '../../data/merge.ts';
import { sourceLabel } from '../../domain/facts.ts';
import { fmtBrl, fmtCompact, fmtNumber, fmtPct, fmtSigned, fmtSignedPct } from '../../domain/format.ts';
import { buildDossier, inputRows, videoTitle, type ConceptDossier as Dossier } from '../../domain/opportunity.ts';
import { calendarTimeline, milestonesFor } from '../../domain/reference.ts';
import { BandChart, bandRows } from '../../ui/BandChart.tsx';
import { Bar, CloseButton, DivBar, Empty } from '../../ui/primitives.tsx';

function Contributions({ dossier }: { dossier: Dossier }) {
  const max = Math.max(...dossier.factors.map(f => Math.abs(f.cell.contribution ?? 0)), 0.25);
  return (
    <div className="contrib">
      {dossier.factors.map(({ definition, cell }) => {
        const present = cell.present && cell.contribution !== null;
        return (
          <div key={definition.factorName} className="contrib__row" data-present={present}>
            <span className="contrib__name">
              {definition.titleZh}
              <span className="num muted"> {fmtSigned(cell.weight ?? definition.weight, 2)}</span>
            </span>
            {present ? <DivBar value={cell.contribution} max={max} /> : <span className="dbar dbar--na" aria-hidden="true" />}
            <span className="contrib__value num">
              {present ? (
                <>
                  {fmtSigned(cell.contribution, 3)} <span className="muted">z {fmtSigned(cell.zscore)}</span>
                </>
              ) : (
                <span className="muted">缺失</span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Evidence({ dossier }: { dossier: Dossier }) {
  const present = dossier.factors.filter(f => f.row);
  if (!present.length) return <Empty title="无截面行" />;
  return (
    <div className="evidence">
      {present.map(({ definition, row }) => (
        <details key={definition.factorName} className="evidence__item">
          <summary>
            <span>{definition.titleZh}</span>
            <span className="num muted">
              原始 {fmtNumber(row!.rawValue, 3)} · z {fmtSigned(row!.zscore)} · 分位 {fmtNumber(row!.rankPct, 1)}% · n={row!.sampleSize}
            </span>
          </summary>
          {typeof row!.inputs['formula'] === 'string' ? <code className="formula">{row!.inputs['formula']}</code> : null}
          <dl className="kv">
            {inputRows(row!.inputs).map(({ key, value }) => (
              <div key={key}>
                <dt className="mono">{key}</dt>
                <dd className="mono">{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      ))}
    </div>
  );
}

// Comex publishes the latest month, the month before and the same month a year earlier.
function ImportSeries({ series }: { series: ComexNcmSeries }) {
  const last = series.points.at(-1);
  const max = Math.max(...series.points.map(p => p.valueUsdFob), 1);
  return (
    <div className="ncm">
      <div className="ncm__head">
        <span className="mono">NCM {series.ncmCode}</span> <span className="muted">{series.label}</span>
      </div>
      <div className="ncm__grid">
        <ol className="ncm__bars">
          {series.points.map((p, i) => (
            <li key={p.period} data-current={i === series.points.length - 1}>
              <span className="ncm__period num">{p.period}</span>
              <Bar value={p.valueUsdFob} max={max} tone={i === series.points.length - 1 ? 'accent' : 'muted'} />
              <span className="num">US$ {fmtCompact(p.valueUsdFob)}</span>
            </li>
          ))}
        </ol>
        <dl className="ncm__deltas">
          <div>
            <dt>环比</dt>
            <dd className={`fig ${(last?.momPct ?? 0) >= 0 ? 'up' : 'down'}`}>{fmtSignedPct(last?.momPct ?? null, 1)}</dd>
          </div>
          <div>
            <dt>同比</dt>
            <dd className={`fig ${(last?.yoyPct ?? 0) >= 0 ? 'up' : 'down'}`}>{fmtSignedPct(last?.yoyPct ?? null, 1)}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

const ANVISA_STATUS: Record<string, string> = { registered: '有效', registro_ativo: '有效', vencido: '已过期' };

function PrivateBlock({ conceptKey, factors, catalog }: { conceptKey: string; factors: FactorsSnapshot; catalog: CatalogSnapshot }) {
  const { overlay } = useOverlay();
  const merged = useMemo(
    () => mergeConcepts(factors.opportunityBoard, catalog.categoryPriceBands, overlay).find(c => c.join.conceptKey === conceptKey),
    [overlay, factors, catalog, conceptKey],
  );
  if (!overlay) return null;
  const skus = merged?.privateSkuEconomicsList ?? [];
  const pains = merged?.privateBuyerPainList ?? [];
  return (
    <section className="dossier-sec private-block">
      <h3>
        私域 · {overlay.tenantLabel}
        {overlay.period ? <span className="num muted"> {overlay.period.startDate} → {overlay.period.endDate}</span> : null}
      </h3>
      {!skus.length && !pains.length ? <Empty title="无此品类记录" /> : null}
      {skus.length ? (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>SKU</th>
                <th className="r">到岸 ¥</th>
                <th className="r">销量</th>
                <th className="r">GMV</th>
                <th className="r">净利率</th>
                <th className="r">退货率</th>
                <th className="r">付费 ROAS</th>
                <th className="r">保本 ROAS</th>
                <th className="r">库存天</th>
                <th className="r">补货周期</th>
              </tr>
            </thead>
            <tbody>
              {skus.map((s, i) => (
                <tr key={`${s.sellerSku ?? s.productKey ?? 'concept'}-${i}`}>
                  <td className="mono">{s.sellerSku ?? s.productKey ?? '品类汇总'}</td>
                  <td className="r num">{fmtNumber(s.landedCostRmb, 2)}</td>
                  <td className="r num">{fmtNumber(s.unitsSold ?? null)}</td>
                  <td className="r num">{fmtBrl(s.gmvBrl ?? null, 0)}</td>
                  <td className="r num">{fmtPct(s.netMarginPct, 1)}</td>
                  <td className="r num">{fmtPct(s.actualReturnRatePct, 1)}</td>
                  <td className="r num">{fmtNumber(s.paidRoas ?? null, 2)}</td>
                  <td className="r num">{fmtNumber(s.breakevenRoas ?? null, 2)}</td>
                  <td className="r num">{s.stockDays}</td>
                  <td className="r num">{s.reorderLeadDays ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {pains.map((pain, i) => (
        <div key={`${pain.channel ?? 'all'}-${i}`} className="pain">
          <span className="muted">
            买家异议 · n={pain.sampleCount}
            {pain.channel ? ` · ${pain.channel}` : ''}
          </span>
          <ol className="hbars">
            {[...pain.topObjections, ...pain.returnReasons.map(r => ({ label: `退货：${r.reason}`, sharePct: r.sharePct }))].map(o => (
              <li key={o.label}>
                <span className="hbars__name">{o.label}</span>
                <Bar value={o.sharePct} max={100} tone="signal" />
                <span className="num">{fmtPct(o.sharePct, 0)}</span>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}

export function ConceptDossier({
  conceptKey,
  factors,
  catalog,
  macro,
  reference,
  onClose,
}: {
  conceptKey: string;
  factors: FactorsSnapshot;
  catalog: CatalogSnapshot;
  macro: MacroSnapshot;
  reference: BrazilReferenceSnapshot;
  onClose: () => void;
}) {
  const dossier = useMemo(() => buildDossier(conceptKey, factors, catalog, macro), [conceptKey, factors, catalog, macro]);
  const milestones = useMemo(
    () => milestonesFor(conceptKey, calendarTimeline(reference.retailCalendar, reference.editionDate)),
    [conceptKey, reference],
  );
  if (!dossier) {
    return (
      <>
        <header className="sheet__head">
          <h2>未找到 {conceptKey}</h2>
          <CloseButton onClick={onClose} />
        </header>
        <div className="sheet__scroll">
          <Empty title="不在本期机会榜" />
        </div>
      </>
    );
  }
  const { entry } = dossier;
  const presentWeight = dossier.factors.reduce((s, f) => s + (f.cell.present ? Math.abs(f.cell.weight ?? 0) : 0), 0);
  const presentContribution = dossier.factors.reduce((s, f) => s + (f.cell.present ? f.cell.contribution ?? 0 : 0), 0);
  const matches = dossier.recomputed !== null && Math.abs(dossier.recomputed - entry.compositeScore) < 1e-3;
  const sources = new Map<string, typeof dossier.products>();
  for (const p of dossier.products) sources.set(p.source, [...(sources.get(p.source) ?? []), p]);
  const productBy = new Map(dossier.products.map(p => [p.productKey, p]));
  const maxPlays = Math.max(...dossier.videos.map(v => v.plays ?? 0), 1);

  return (
    <>
      <header className="sheet__head">
        <div>
          <div className="sheet__rank">
            <span className="num">
              #{dossier.rank} / {dossier.total}
            </span>
            <span className="mono">{entry.conceptKey}</span>
          </div>
          <h2>
            {entry.labelZh} <span className="sheet__pt">{entry.label}</span>
          </h2>
        </div>
        <CloseButton onClick={onClose} />
      </header>
      <div className="sheet__scroll">
        <div className="tiles tiles--4">
          <div className="tile">
            <div className="tile__label">综合机会分</div>
            <div className="tile__value fig">{fmtSigned(entry.compositeScore)}</div>
          </div>
          <div className="tile">
            <div className="tile__label">截面 z</div>
            <div className="tile__value fig">{fmtSigned(entry.zscore)}</div>
          </div>
          <div className="tile">
            <div className="tile__label">分位</div>
            <div className="tile__value fig">{fmtPct(entry.rankPct, 1)}</div>
          </div>
          <div className="tile">
            <div className="tile__label">因子覆盖</div>
            <div className="tile__value fig">
              {dossier.factors.filter(f => f.cell.present).length}/{dossier.factors.length}
            </div>
            <div className="tile__sub">
              <span className={`tier-tag tier-tag--${entry.confidenceTier ?? 'high'}`}>{entry.confidenceTier === 'low' ? '低置信' : '高置信'}</span>
            </div>
          </div>
        </div>
        <p className={`recompute ${matches ? 'recompute--ok' : 'recompute--warn'}`}>
          <span className="num">
            Σ贡献 {fmtSigned(presentContribution, 4)} ÷ Σ权重 {fmtNumber(presentWeight, 2)} = <b>{fmtSigned(dossier.recomputed, 4)}</b>
          </span>
          <span>{matches ? '✓ 复算一致' : '⚠ 与发布值不一致'}</span>
        </p>

        <section className="dossier-sec">
          <h3>因子贡献</h3>
          <Contributions dossier={dossier} />
        </section>

        <section className="dossier-sec">
          <h3>因子输入</h3>
          <Evidence dossier={dossier} />
        </section>

        <section className="dossier-sec">
          <h3>
            价格带 · R$
            {dossier.priceBand ? <span className="num muted"> n={dossier.priceBand.sampleCount}</span> : null}
          </h3>
          {dossier.priceBand ? (
            <>
              <BandChart rows={bandRows(dossier.priceBand)} />
              <Link className="text-link" to={`/simulator?c=${encodeURIComponent(entry.conceptKey)}`}>
                定价沙盘 →
              </Link>
            </>
          ) : (
            <Empty title="0 个标价样本" />
          )}
        </section>

        {milestones.length ? (
          <section className="dossier-sec">
            <h3>旺季节点</h3>
            <ol className="milestones">
              {[...milestones].sort((a, b) => a.daysToDate - b.daysToDate).map(m => (
                <li key={m.entry.key} data-phase={m.phase}>
                  <span>{m.label}</span>
                  <span className="num">{m.targetDate.slice(2)}</span>
                  <span className="num muted">备货截止 {m.targetCutoffDate.slice(5)}</span>
                  <span className="num">{m.phase === 'past' ? '已过' : `${m.daysToDate} 天`}</span>
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        {dossier.shelf ? (
          <section className="dossier-sec">
            <h3>需求与货架</h3>
            <div className="tiles tiles--2">
              <div className="tile">
                <div className="tile__label">TikTok 强度</div>
                <div className="tile__value fig">{fmtNumber(dossier.shelf.tiktokIntensity, 2)}</div>
              </div>
              <div className="tile">
                <div className="tile__label">货架饱和度</div>
                <div className="tile__value fig">{fmtNumber(dossier.shelf.shelfSaturation, 2)}</div>
              </div>
            </div>
            {dossier.shelf.sources.length ? (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>来源</th>
                    <th className="r">商品</th>
                    <th className="r">信号</th>
                    <th className="r">均价</th>
                  </tr>
                </thead>
                <tbody>
                  {dossier.shelf.sources.map(s => (
                    <tr key={s.source}>
                      <td>{sourceLabel(s.source)}</td>
                      <td className="r num">{s.itemCount}</td>
                      <td className="r num">{s.signalCount}</td>
                      <td className="r num">{fmtBrl(s.avgPriceBrl)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </section>
        ) : null}

        {dossier.importSeries.length ? (
          <section className="dossier-sec">
            <h3>进口供给 · US$ FOB</h3>
            {dossier.importSeries.map(s => (
              <ImportSeries key={s.seriesKey} series={s} />
            ))}
          </section>
        ) : null}

        <section className="dossier-sec">
          <h3>
            匹配商品 <span className="num muted">{dossier.products.length}</span>
          </h3>
          {dossier.products.length ? (
            [...sources.entries()].map(([source, products]) => (
              <div key={source} className="product-group">
                <div className="product-group__head">
                  {sourceLabel(source)} <span className="num muted">{products.length}</span>
                </div>
                <ul className="products">
                  {products.slice(0, 6).map(p => (
                    <li key={p.productKey}>
                      <span className="products__rank num">{p.rank ?? '—'}</span>
                      <span className="products__title">
                        {p.url ? (
                          <a href={p.url} target="_blank" rel="noreferrer noopener">
                            {p.title}
                          </a>
                        ) : (
                          p.title
                        )}
                      </span>
                      <span className="products__price num">{fmtBrl(p.priceBrl)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          ) : (
            <Empty title="0 件" />
          )}
        </section>

        {dossier.videos.length ? (
          <section className="dossier-sec">
            <h3>
              关联视频 <span className="num muted">{dossier.videos.length}</span>
            </h3>
            <ol className="hbars hbars--wide">
              {dossier.videos.map(v => (
                <li key={v.videoKey}>
                  <a className="hbars__name" href={v.url ?? undefined} target="_blank" rel="noreferrer noopener">
                    {videoTitle(v, v.productKey ? productBy.get(v.productKey) : undefined)}
                  </a>
                  <Bar value={v.plays} max={maxPlays} />
                  <span className="num">{fmtCompact(v.plays)}</span>
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        {dossier.anvisa ? (
          <section className="dossier-sec">
            <h3>ANVISA 登记</h3>
            <div className="tiles tiles--3">
              <div className="tile">
                <div className="tile__label">匹配登记</div>
                <div className="tile__value fig">{dossier.anvisa.items}</div>
              </div>
              <div className="tile">
                <div className="tile__label">有效</div>
                <div className="tile__value fig up">{dossier.anvisa.active}</div>
              </div>
              <div className="tile">
                <div className="tile__label">已过期</div>
                <div className="tile__value fig down">{dossier.anvisa.statuses['vencido'] ?? 0}</div>
              </div>
            </div>
            {dossier.anvisaSamples.length ? (
              <ul className="anvisa">
                {dossier.anvisaSamples.slice(0, 8).map(s => (
                  <li key={s.externalId}>
                    <span>{s.title}</span>
                    <span className={`num ${s.statusLabel === 'vencido' ? 'down' : 'muted'}`}>
                      {ANVISA_STATUS[s.statusLabel ?? ''] ?? s.statusLabel} · {s.expiresAt ?? '—'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}

        <PrivateBlock conceptKey={entry.conceptKey} factors={factors} catalog={catalog} />
      </div>
    </>
  );
}
