import { useMemo } from 'react';
import { useOverlay, useSnapshots } from '../app/data.tsx';
import { setParam, useLocation } from '../app/router.tsx';
import type { ConnectorHealthEntry, PrivateCreatorCreditRow, RisingQuery } from '../data/contract.ts';
import { adCreativesByVideo, lensEnabled, mergeCreators } from '../data/merge.ts';
import { sourceLabel } from '../domain/facts.ts';
import { fmtBrl, fmtCompact, fmtDate, fmtNumber, fmtPct, fmtSigned } from '../domain/format.ts';
import { videoTitle, weightedFactors } from '../domain/opportunity.ts';
import { Bar, Empty, PageHead, Panel, Sheet, StatusTag, Tile } from '../ui/primitives.tsx';
import { ConceptDossier } from './radar/ConceptDossier.tsx';
import { FactorMatrix, WeightRibbon } from './radar/FactorMatrix.tsx';

const QUERY_SOURCES = ['mercadolivre', 'shopee_br', 'google_trends_br'] as const;

const CREDIT_TIER: Record<PrivateCreatorCreditRow['creditTier'], string> = { trusted: '可信', watch: '观察', blacklist: '拉黑', new: '新人' };
const FATIGUE: Record<string, string> = { scaling: '放量', stable: '稳定', fatiguing: '衰减', kill: '关停' };

function QueryColumn({ source, queries, health }: { source: string; queries: RisingQuery[]; health: ConnectorHealthEntry | undefined }) {
  const max = Math.max(...queries.map(q => q.score ?? 0), 1);
  // A source that gives every term the same score carries order only; equal bars would imply a measurement.
  const scored = new Set(queries.map(q => q.score)).size > 1;
  return (
    <div className="query-col">
      <div className="query-col__head">
        <b>{sourceLabel(source)}</b>
        <span className="num muted">{queries.length}</span>
        {health && health.status !== 'ok' ? <StatusTag status={health.status} /> : null}
      </div>
      {queries.length ? (
        <ol className="queries">
          {queries.slice(0, 12).map((q, i) => (
            <li key={`${q.term}-${i}`}>
              <span className="queries__rank num">{i + 1}</span>
              <span className="queries__term">
                {q.url ? (
                  <a href={q.url} target="_blank" rel="noreferrer noopener">
                    {q.term}
                  </a>
                ) : (
                  q.term
                )}
              </span>
              {scored ? <Bar value={q.score} max={max} tone="muted" /> : <span />}
            </li>
          ))}
        </ol>
      ) : (
        <Empty title="本期 0 条" />
      )}
    </div>
  );
}

export default function Radar() {
  const [factors, catalog, macro, health, reference] = useSnapshots('factors', 'catalog', 'macro', 'health', 'reference');
  const { overlay } = useOverlay();
  const { params } = useLocation();
  const open = params.get('c');
  const board = factors.opportunityBoard;
  const weighted = useMemo(() => weightedFactors(factors.factorDefinitions, board), [factors, board]);
  const healthBy = useMemo(() => new Map(health.connectors.map(c => [c.source, c])), [health]);

  const creators = useMemo(
    () =>
      mergeCreators(catalog.creators, overlay)
        .filter(c => c.publicCreator)
        .sort((a, b) => (a.publicCreator?.rank ?? Infinity) - (b.publicCreator?.rank ?? Infinity)),
    [catalog, overlay],
  );
  const showCredit = lensEnabled(overlay, 'creator_credit');
  const maxFollowers = Math.max(...creators.map(c => c.publicCreator?.followers ?? 0), 1);
  const hasSold = creators.some(c => c.publicCreator?.soldCount !== null);
  const hasGmv = creators.some(c => c.publicCreator?.gmv !== null);
  const shops = Object.values(catalog.shops);
  const fastmoss = healthBy.get('fastmoss');

  const videos = [...catalog.viralVideos].sort((a, b) => (b.plays ?? 0) - (a.plays ?? 0));
  const maxPlays = Math.max(...videos.map(v => v.plays ?? 0), 1);
  const productBy = useMemo(() => new Map(catalog.products.map(p => [p.productKey, p])), [catalog]);
  const conceptZh = useMemo(() => new Map(board.map(e => [e.conceptKey, e.labelZh])), [board]);
  const creatives = useMemo(() => adCreativesByVideo(overlay), [overlay]);
  const showCreatives = lensEnabled(overlay, 'ad_creative_economics');

  const high = board.filter(e => e.confidenceTier !== 'low').length;
  const top = board[0];
  const bySource = (source: string) => catalog.products.filter(p => p.source === source).length;
  const totalPlays = videos.reduce((s, v) => s + (v.plays ?? 0), 0);

  return (
    <div className="wrap page radar">
      <PageHead title="机会雷达">
        <span className="num">{fmtDate(factors.editionDate)}</span>
        <span>
          <span className="num">{board.length}</span> 个品类 · <span className="num">{weighted.length}</span> 个计分因子
        </span>
      </PageHead>

      <div className="tiles tiles--6">
        <Tile label="品类" value={board.length} sub={<span className="muted">高置信 {high} · 低置信 {board.length - high}</span>} />
        <Tile label={`首位 · ${top?.labelZh ?? '—'}`} value={fmtSigned(top?.compositeScore ?? null)} sub={<span className="muted">{top?.label}</span>} />
        <Tile
          label="商品样本"
          value={catalog.products.length}
          sub={<span className="muted">Buscapé {bySource('buscape')} · Amazon {bySource('amazon_br')} · FastMoss {bySource('fastmoss')}</span>}
        />
        <Tile label="上升搜索" value={catalog.risingQueryCounts.total} sub={<span className="muted">电商 {catalog.risingQueryCounts.commerce} · 热点 {catalog.risingQueryCounts.generalTrend}</span>} />
        <Tile label="带货视频" value={videos.length} sub={<span className="muted">播放 {fmtCompact(totalPlays)}</span>} />
        <Tile label="达人 · 店铺" value={`${creators.length} · ${shops.length}`} sub={fastmoss ? <StatusTag status={fastmoss.status} /> : null} />
      </div>

      <section className="section">
        <WeightRibbon factors={weighted} />
        <Panel className="matrix-panel" title="因子矩阵" meta={<span className="matrix-legend">
          <span className="legend-ramp" aria-hidden="true">
            {[-2, -1, 0, 1, 2].map(z => (
              <i key={z} style={{ background: `color-mix(in oklab, var(--${z >= 0 ? 'accent' : 'signal'}) ${Math.min(1, Math.abs(z) / 2) * 88}%, var(--neutral-cell))` }} />
            ))}
          </span>
          <span className="num">z −2 … +2</span>
          <span className="legend-missing" aria-hidden="true" />
          <span>缺失</span>
        </span>}>
          <FactorMatrix board={board} factors={weighted} onOpen={key => setParam('c', key)} />
        </Panel>
      </section>

      <Panel className="section" id="demand" title="上升搜索词">
        <div className="query-grid">
          {QUERY_SOURCES.map(source => (
            <QueryColumn key={source} source={source} queries={catalog.risingQueries.filter(q => q.source === source)} health={healthBy.get(source)} />
          ))}
        </div>
      </Panel>

      <div className="grid section" id="channels">
        <Panel className={shops.length ? 'span-7' : 'span-12'} title="FastMoss 达人榜" meta={<>{creators.length} 位 · 粉丝</>}>
          <div className="table-scroll">
            <table className="data-table creators">
              <thead>
                <tr>
                  <th className="r">#</th>
                  <th>达人</th>
                  <th className="creators__cat">类目</th>
                  <th className="creators__bar">粉丝</th>
                  {hasSold ? <th className="r">销量</th> : null}
                  {hasGmv ? <th className="r">GMV</th> : null}
                  {showCredit ? <th>私域信用</th> : null}
                  {showCredit ? <th className="r">净 ROAS</th> : null}
                </tr>
              </thead>
              <tbody>
                {creators.map(({ publicCreator: c, privateCreatorCredit: credit }) => (
                  <tr key={c!.creatorKey}>
                    <td className="r num muted">{c!.rank ?? '—'}</td>
                    <td className="creators__who">
                      {c!.url ? (
                        <a href={c!.url} target="_blank" rel="noreferrer noopener">
                          {c!.name}
                        </a>
                      ) : (
                        c!.name
                      )}
                      {c!.creatorHandle ? <span className="mono muted">@{c!.creatorHandle}</span> : null}
                    </td>
                    <td className="muted creators__cat">{c!.category ?? '—'}</td>
                    <td className="creators__bar">
                      <span className="bar-cell">
                        <Bar value={c!.followers} max={maxFollowers} tone="accent" />
                        <span className="num">{fmtCompact(c!.followers)}</span>
                      </span>
                    </td>
                    {hasSold ? <td className="r num">{fmtCompact(c!.soldCount)}</td> : null}
                    {hasGmv ? <td className="r num">{fmtBrl(c!.gmv, 0)}</td> : null}
                    {showCredit ? <td>{credit ? `${CREDIT_TIER[credit.creditTier]} · 履约 ${fmtPct(credit.fulfillmentRatePct, 0)}` : '—'}</td> : null}
                    {showCredit ? <td className="r num">{fmtNumber(credit?.netRoas ?? null, 2)}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        {shops.length ? (
          <Panel className="span-5" title="FastMoss 店铺动量" meta={<>{shops.length} 家</>}>
            <ol className="hbars">
              {shops.map(s => (
                <li key={s.shopKey}>
                  <span className="hbars__name">{s.name}</span>
                  <span className="num">{fmtNumber(s.momentumScore, 2)}</span>
                </li>
              ))}
            </ol>
          </Panel>
        ) : null}
      </div>

      <Panel className="section" id="videos" title="FastMoss 起量视频" meta={<>{videos.length} 条 · 按播放</>}>
        <div className="table-scroll">
          <table className="data-table videos-table">
            <thead>
              <tr>
                <th className="r">#</th>
                <th>视频 / 关联商品</th>
                <th>品类</th>
                <th className="videos-table__plays">播放</th>
                <th className="r">点赞</th>
                <th className="r">互动率</th>
                {showCreatives ? <th className="r">私域 ROAS</th> : null}
                {showCreatives ? <th className="r">消耗</th> : null}
                {showCreatives ? <th>素材状态</th> : null}
              </tr>
            </thead>
            <tbody>
              {videos.map((v, i) => {
                const product = v.productKey ? productBy.get(v.productKey) : undefined;
                const ads = creatives.get(v.videoKey) ?? [];
                const spend = ads.reduce((s, c) => s + c.spendBrl, 0);
                const gmv = ads.reduce((s, c) => s + c.gmvBrl, 0);
                return (
                  <tr key={v.videoKey}>
                    <td className="r num muted">{i + 1}</td>
                    <td className="videos-table__title">
                      <a href={v.url ?? undefined} target="_blank" rel="noreferrer noopener">
                        {videoTitle(v, product)}
                      </a>
                    </td>
                    <td>
                      {product?.conceptKey ? (
                        <button type="button" className="link-btn" onClick={() => setParam('c', product.conceptKey)}>
                          {conceptZh.get(product.conceptKey) ?? product.conceptKey}
                        </button>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="videos-table__plays">
                      <span className="bar-cell">
                        <Bar value={v.plays} max={maxPlays} />
                        <span className="num">{fmtCompact(v.plays)}</span>
                      </span>
                    </td>
                    <td className="r num">{fmtCompact(v.likes)}</td>
                    <td className="r num">{v.plays && v.likes !== null ? fmtPct((v.likes / v.plays) * 100, 2) : '—'}</td>
                    {showCreatives ? <td className="r num">{spend > 0 ? fmtNumber(gmv / spend, 2) : '—'}</td> : null}
                    {showCreatives ? <td className="r num">{ads.length ? fmtBrl(spend, 0) : '—'}</td> : null}
                    {showCreatives ? <td>{ads.length ? ads.map(c => FATIGUE[c.fatigueStatus]).join(' / ') : '—'}</td> : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      <Sheet open={open !== null} onClose={() => setParam('c', null, { replace: true })} label="概念档案">
        {open ? (
          <ConceptDossier
            conceptKey={open}
            factors={factors}
            catalog={catalog}
            macro={macro}
            reference={reference}
            onClose={() => setParam('c', null, { replace: true })}
          />
        ) : null}
      </Sheet>
    </div>
  );
}
