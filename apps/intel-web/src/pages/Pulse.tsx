import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useEdition, useSnapshot, useSnapshots } from '../app/data.tsx';
import { Link, useLocation } from '../app/router.tsx';
import type {
  BriefingFact,
  BriefingInsight,
  ComexNcmSeries,
  FactorDefinition,
  OpportunityBoardEntry,
  BrazilRetailCalendarEntry,
} from '../data/contract.ts';
import { factValue, sourceLabel } from '../domain/facts.ts';
import { fmtCompact, fmtDate, fmtNumber, fmtPct, fmtSigned, fmtSignedPct } from '../domain/format.ts';
import { coverage, weightedFactors } from '../domain/opportunity.ts';
import { calendarTimeline, dayOfYear, type CalendarMilestone } from '../domain/reference.ts';
import { LineChart } from '../ui/LineChart.tsx';
import { Bar, CloseButton, Delta, DivBar, PageHead, Panel, Spark, StatusIcon, Tile, useWidth } from '../ui/primitives.tsx';

// ---------- signal types & fact categories ----------

const SIGNAL: Record<string, { label: string; tone: 'accent' | 'ink' | 'signal' | 'gold'; to: string }> = {
  opportunity: { label: '机会', tone: 'accent', to: '/radar' },
  demand: { label: '需求', tone: 'accent', to: '/radar' },
  creator: { label: '达人', tone: 'accent', to: '/radar#channels' },
  supply: { label: '供给', tone: 'ink', to: '/#imports' },
  macro: { label: '汇率', tone: 'ink', to: '/simulator' },
  geo: { label: '地域', tone: 'gold', to: '/geo' },
  risk: { label: '风险', tone: 'signal', to: '/pipeline' },
  health: { label: '管线', tone: 'signal', to: '/pipeline' },
};

const signalOf = (type: string) => SIGNAL[type] ?? { label: type, tone: 'ink' as const, to: '/' };

function insightLink(insight: BriefingInsight): string {
  if (insight.relatedConceptKey) return `/radar?c=${encodeURIComponent(insight.relatedConceptKey)}`;
  if (insight.relatedStateCode) return `/geo?uf=${encodeURIComponent(insight.relatedStateCode)}`;
  return signalOf(insight.signalType).to;
}

const CATEGORY_LABELS: Record<string, string> = {
  macro_fx: '汇率',
  macro_rates: '利率与通胀',
  macro_import: '进口',
  opportunity: '机会因子',
  supply_wave: '供给波',
  price_gap: '价格带',
  creator: '达人',
  geo: '地理',
  catalog: '样本',
  health: '管线',
};

// ---------- fact tracing ----------

interface FactTrace {
  facts: readonly BriefingFact[];
  citedBy: Map<string, BriefingInsight[]>;
  active: string | null;
  open: (factId: string, anchor: HTMLElement) => void;
}

const FactContext = createContext<FactTrace | null>(null);

function FactRef({ id }: { id: string }) {
  const trace = useContext(FactContext);
  if (!trace?.facts.some(f => f.factId === id)) return <span className="fact-ref fact-ref--dead">{id}</span>;
  return (
    <button type="button" className="fact-ref" data-active={trace.active === id} onClick={e => trace.open(id, e.currentTarget)}>
      {id}
    </button>
  );
}

function FactPopover({ fact, anchor, citedBy, onClose }: { fact: BriefingFact; anchor: HTMLElement; citedBy: BriefingInsight[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(320, window.innerWidth - 24);
      setPos({
        top: rect.bottom + window.scrollY + 8,
        left: Math.max(12, Math.min(rect.left + window.scrollX - 16, window.scrollX + window.innerWidth - width - 12)),
      });
    };
    place();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    window.addEventListener('resize', place);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [anchor, onClose]);

  useEffect(() => {
    if (pos) ref.current?.focus();
  }, [pos]);

  if (!pos) return null;
  return (
    <div ref={ref} className="fact-pop" role="dialog" aria-label={`事实 ${fact.factId}`} tabIndex={-1} style={pos}>
      <div className="fact-pop__head">
        <span className="mono">{fact.factId}</span>
        <CloseButton onClick={onClose} />
      </div>
      <p className="fact-pop__label">{fact.label}</p>
      <div className="fact-pop__value fig">{factValue(fact)}</div>
      <dl className="fact-pop__grid">
        <dt>原始值</dt>
        <dd className="mono">{String(fact.value)}</dd>
        <dt>来源</dt>
        <dd>{sourceLabel(fact.source)}</dd>
        <dt>期间</dt>
        <dd className="mono">{fact.period}</dd>
        {citedBy.length ? (
          <>
            <dt>引用</dt>
            <dd>{citedBy.map(i => i.title).join(' · ')}</dd>
          </>
        ) : null}
      </dl>
      <a className="fact-pop__jump" href={`#fact-${fact.factId}`} onClick={onClose}>
        证据台账 ↓
      </a>
    </div>
  );
}

function FactProvider({ facts, insights, children }: { facts: readonly BriefingFact[]; insights: readonly BriefingInsight[]; children: ReactNode }) {
  const [active, setActive] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const citedBy = useMemo(() => {
    const map = new Map<string, BriefingInsight[]>();
    for (const insight of insights) for (const id of insight.factIds) map.set(id, [...(map.get(id) ?? []), insight]);
    return map;
  }, [insights]);
  const trace: FactTrace = useMemo(
    () => ({
      facts,
      citedBy,
      active: active?.id ?? null,
      open: (id, anchor) => setActive(current => (current?.id === id && current.anchor === anchor ? null : { id, anchor })),
    }),
    [facts, citedBy, active],
  );
  const fact = active ? facts.find(f => f.factId === active.id) : undefined;
  return (
    <FactContext value={trace}>
      {children}
      {fact && active ? (
        <FactPopover fact={fact} anchor={active.anchor} citedBy={citedBy.get(fact.factId) ?? []} onClose={() => setActive(null)} />
      ) : null}
    </FactContext>
  );
}

// ---------- signals ----------

// Scenario parameters (a 1,000-dollar basket, a 30-day window) carry no information on their own.
const isParameter = (fact: BriefingFact) => fact.source === 'briefing_model';

function Signals({ insights, facts }: { insights: readonly BriefingInsight[]; facts: readonly BriefingFact[] }) {
  const byId = useMemo(() => new Map(facts.map(f => [f.factId, f])), [facts]);
  return (
    <ol className="signals">
      {insights.map(insight => {
        const signal = signalOf(insight.signalType);
        const cited = insight.factIds.flatMap(id => byId.get(id) ?? []).filter(f => !isParameter(f));
        return (
          <li key={insight.id} className={`signal signal--${signal.tone}`}>
            <Link className="signal__head" to={insightLink(insight)}>
              <span className="signal__type">{signal.label}</span>
              <span className="signal__title">{insight.title}</span>
            </Link>
            <dl className="signal__facts">
              {cited.slice(0, 4).map(f => (
                <div key={f.factId}>
                  <dt>{f.label}</dt>
                  <dd>
                    <span className="fig">{factValue(f)}</span>
                    <FactRef id={f.factId} />
                  </dd>
                </div>
              ))}
            </dl>
          </li>
        );
      })}
    </ol>
  );
}

// ---------- opportunity board ----------

function Board({ board, factors, limit = 10 }: { board: readonly OpportunityBoardEntry[]; factors: readonly FactorDefinition[]; limit?: number }) {
  const max = Math.max(...board.map(e => Math.abs(e.compositeScore)), 0.5);
  return (
    <ol className="board">
      {board.slice(0, limit).map((e, i) => {
        const { present, total } = coverage(e, factors);
        return (
          <li key={e.conceptKey} data-tier={e.confidenceTier ?? 'high'}>
            <Link to={`/radar?c=${encodeURIComponent(e.conceptKey)}`}>
              <span className="board__rank num">{i + 1}</span>
              <span className="board__name">
                {e.labelZh}
                <span className="muted">{e.label}</span>
              </span>
              <DivBar value={e.compositeScore} max={max} />
              <span className="board__score num">{fmtSigned(e.compositeScore)}</span>
              <span className="board__cov num" title={e.confidenceTier === 'low' ? '低置信' : '高置信'}>
                {present}/{total}
              </span>
            </Link>
          </li>
        );
      })}
    </ol>
  );
}

// ---------- import wave ----------

const WAVE_CLAMP = 100;

function ImportWave({ series, labelOf }: { series: readonly ComexNcmSeries[]; labelOf: (s: ComexNcmSeries) => string }) {
  const rows = series
    .map(s => ({ s, last: s.points.at(-1) }))
    .filter(r => r.last)
    .sort((a, b) => (b.last!.momPct ?? -Infinity) - (a.last!.momPct ?? -Infinity));
  const maxValue = Math.max(...rows.map(r => r.last!.valueUsdFob), 1);
  return (
    <div className="wave">
      <div className="wave__row wave__row--head" aria-hidden="true">
        <span>NCM</span>
        <span>品类</span>
        <span className="r">进口额 FOB</span>
        <span className="wave__axis">
          环比 <i>−100%</i>
          <i>0</i>
          <i>+100%</i>
        </span>
        <span className="wave__axis">
          同比 <i>−100%</i>
          <i>0</i>
          <i>+100%</i>
        </span>
      </div>
      <ol>
        {rows.map(({ s, last }) => (
          <li key={s.seriesKey} className="wave__row">
            <span className="mono wave__code">{s.ncmCode}</span>
            <span className="wave__name" title={s.label}>
              {s.conceptKey ? <Link to={`/radar?c=${encodeURIComponent(s.conceptKey)}`}>{labelOf(s)}</Link> : labelOf(s)}
            </span>
            <span className="wave__value">
              <Bar value={last!.valueUsdFob} max={maxValue} tone="muted" />
              <span className="num">{fmtCompact(last!.valueUsdFob)}</span>
            </span>
            <span className="wave__pct">
              <DivBar value={last!.momPct} max={WAVE_CLAMP} />
              <span className={`num ${(last!.momPct ?? 0) >= 0 ? 'up' : 'down'}`}>{fmtSignedPct(last!.momPct, 1)}</span>
            </span>
            <span className="wave__pct">
              <DivBar value={last!.yoyPct} max={WAVE_CLAMP} />
              <span className={`num ${(last!.yoyPct ?? 0) >= 0 ? 'up' : 'down'}`}>{fmtSignedPct(last!.yoyPct, 1)}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ---------- retail calendar ----------

const MONTHS = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
const MONTH_START = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
const ROW_H = 22;
const LABEL_W = 74;

function RetailCalendar({ entries, today }: { entries: readonly BrazilRetailCalendarEntry[]; today: string }) {
  const [ref, width] = useWidth<HTMLDivElement>(420);
  const timeline = useMemo(() => calendarTimeline(entries, today), [entries, today]);
  const plotW = Math.max(120, width - LABEL_W - 44);
  const x = (day: number) => LABEL_W + (Math.max(0, Math.min(365, day)) / 365) * plotW;
  const height = 20 + timeline.length * ROW_H + 4;
  const now = dayOfYear(today);
  const next = [...timeline]
    .filter(m => m.phase !== 'past')
    .sort((a, b) => a.daysToDate - b.daysToDate)[0];
  return (
    <div className="cal" ref={ref}>
      {next ? <NextMilestone milestone={next} /> : null}
      <svg width={width} height={height} role="img" aria-label="巴西零售节点与 50 天海运备货窗口">
        {MONTH_START.map((d, i) => (
          <g key={i}>
            <line x1={x(d)} x2={x(d)} y1={14} y2={height} className="grid-line" />
            {plotW / 12 > 22 || i % 2 === 0 ? (
              <text x={x(d) + 2} y={10} className="axis-text">
                {MONTHS[i]}
              </text>
            ) : null}
          </g>
        ))}
        {timeline.map((m, i) => {
          const cy = 20 + i * ROW_H + ROW_H / 2;
          return (
            <g key={m.entry.key} className={`cal__row cal__row--${m.phase}`}>
              <text x={0} y={cy + 4} className="cal__label">
                {m.label}
              </text>
              <rect x={x(m.cutoffDay)} y={cy - 4} width={Math.max(2, x(m.day) - x(m.cutoffDay))} height={8} rx={2} className="cal__window" />
              <circle cx={x(m.day)} cy={cy} r={4.5} className="cal__dot" />
              <text x={x(m.day) + 8} y={cy + 4} className="axis-text">
                {m.targetDate.slice(5)}
              </text>
            </g>
          );
        })}
        <line x1={x(now)} x2={x(now)} y1={12} y2={height} className="cal__today" />
      </svg>
    </div>
  );
}

function NextMilestone({ milestone: m }: { milestone: CalendarMilestone }) {
  return (
    <div className="cal__next">
      <div>
        <span className="tile__label">下一个节点 · {m.label}</span>
        <span className="fig cal__days">{m.daysToDate} 天</span>
      </div>
      <div>
        <span className="tile__label">海运备货截止 {m.targetCutoffDate.slice(5)}</span>
        <span className={`fig cal__days ${m.daysToCutoff < 0 ? 'down' : ''}`}>
          {m.daysToCutoff < 0 ? `已过 ${-m.daysToCutoff} 天` : `剩 ${m.daysToCutoff} 天`}
        </span>
      </div>
    </div>
  );
}

// ---------- latest edition ----------

function LatestEdition({ notice }: { notice?: ReactNode }) {
  const [briefing, macro, factors, manifest, geo, health, reference] = useSnapshots(
    'briefing',
    'macro',
    'factors',
    'manifest',
    'geoStates',
    'health',
    'reference',
  );
  const m = macro.latest;
  const weighted = useMemo(() => weightedFactors(factors.factorDefinitions, factors.opportunityBoard), [factors]);
  const byCategory = useMemo(() => {
    const groups = new Map<string, BriefingFact[]>();
    for (const f of briefing.facts) groups.set(f.category, [...(groups.get(f.category) ?? []), f]);
    return [...groups.entries()];
  }, [briefing.facts]);
  const labelZh = useMemo(() => new Map(factors.opportunityBoard.map(e => [e.conceptKey, e.labelZh])), [factors]);
  const chinaYoy = macro.series.chinaImportTotal.at(-1)?.yoyPct ?? null;

  const topStates = [...geo.states].sort((a, b) => a.incomeRank - b.incomeRank).slice(0, 10);
  const maxIncome = Math.max(...topStates.map(s => s.avgIncomeBrl ?? 0), 1);
  const editionNo = manifest.editions.length - manifest.editions.findIndex(e => e.date === briefing.editionDate);
  const attention = health.connectors.length - health.statusCounts.ok;

  return (
    <FactProvider facts={briefing.facts} insights={briefing.insights}>
      <div className="wrap page pulse">
        {notice}
        <PageHead title="今日脉搏">
          <span className="num">{fmtDate(briefing.editionDate)}</span>
          {editionNo <= manifest.editions.length ? <span>第 {editionNo} 期</span> : null}
          <span className="chip">
            <StatusIcon status={briefing.factGatePassed ? 'ok' : 'error'} />
            <span className="num">{briefing.facts.length}</span> 条事实{briefing.factGatePassed ? '已核' : '未过闸'}
          </span>
          <Link className="chip" to="/pipeline">
            <StatusIcon status={attention > 0 ? 'partial' : 'ok'} />
            来源 <span className="num">{health.statusCounts.ok}/{health.connectors.length}</span>
          </Link>
        </PageHead>

        <div className="tiles tiles--6">
          <Tile
            label="USD/BRL"
            value={fmtNumber(m.usdBrl, 4)}
            sub={<Delta value={m.usdBrlDeltaPct} good="none" />}
            foot={<>PTAX {m.usdBrlDate}</>}
          />
          <Tile label="CNY/BRL" value={fmtNumber(m.cnyBrlEstimate, 4)} sub={<span className="muted">¥10,000 = R$ {fmtNumber((m.cnyBrlEstimate ?? 0) * 10000)}</span>} />
          <Tile label="USD/BRL 30 日振幅" value={fmtPct(m.usdBrl30dVolatilityPct)} />
          <Tile label="Selic" value={fmtPct(m.selicPct)} sub={<Spark values={macro.series.selic.map(p => p.value)} width={96} height={20} />} />
          <Tile
            label="IPCA 月度"
            value={fmtPct(m.ipcaMonthlyPct)}
            sub={<Spark values={macro.series.ipcaMonthly.map(p => p.value)} width={96} height={20} kind="bars" />}
            foot={m.ipcaDate?.slice(0, 7)}
          />
          <Tile
            label={`中国→巴西进口 ${m.chinaImportPeriod ?? ''}`}
            value={`US$ ${fmtCompact(m.chinaImportTotalUsd)}`}
            sub={
              <>
                环比 <Delta value={m.chinaImportMomPct} good="none" /> 同比 <Delta value={chinaYoy} good="none" />
              </>
            }
          />
        </div>

        <section className="section">
          <Signals insights={briefing.insights} facts={briefing.facts} />
        </section>

        <div className="grid section">
          <Panel className="span-7" title="USD/BRL" meta={<>BCB PTAX · {macro.series.usdBrl.length} 个交易日</>}>
            <LineChart
              label="USD/BRL PTAX"
              points={macro.series.usdBrl.map(p => ({ label: p.period.slice(5), value: p.value }))}
              format={v => fmtNumber(v, 4)}
              height={300}
            />
          </Panel>
          <Panel className="span-5" title="综合机会分" meta={<Link to="/radar">全部 {factors.opportunityBoard.length} 个 →</Link>}>
            <Board board={factors.opportunityBoard} factors={weighted} />
          </Panel>
        </div>

        <Panel
          className="section"
          id="imports"
          title="中国→巴西进口 · NCM"
          meta={
            <>
              Comex Stat · {m.chinaImportPeriod} · US$ FOB · {macro.series.ncmImports.length} 个 NCM
            </>
          }
        >
          <ImportWave series={macro.series.ncmImports} labelOf={s => (s.conceptKey ? labelZh.get(s.conceptKey) : undefined) ?? s.label} />
        </Panel>

        <div className="grid section">
          <Panel className="span-5" title="人均月收入" meta={<Link to="/geo">全国 R$ {fmtNumber(geo.brazilTotals.avgIncomeBrl)} →</Link>}>
            <ol className="hbars">
              {topStates.map(s => (
                <li key={s.stateCode}>
                  <Link to={`/geo?uf=${s.stateCode}`}>
                    <span className="mono">{s.stateCode}</span>
                    <span className="hbars__name">{s.stateName}</span>
                    <Bar value={s.avgIncomeBrl} max={maxIncome} tone="accent" />
                    <span className="num">R$ {fmtNumber(s.avgIncomeBrl)}</span>
                  </Link>
                </li>
              ))}
            </ol>
          </Panel>
          <Panel className="span-7" title="零售节点" meta="海运备货提前 50 天">
            <RetailCalendar entries={reference.retailCalendar} today={briefing.editionDate} />
          </Panel>
        </div>

        <Panel className="section ledger" id="ledger" title="证据台账" meta={<>{briefing.facts.length} 条</>}>
          <table className="data-table ledger-table">
            <thead>
              <tr>
                <th className="ledger-table__id">编号</th>
                <th>指标</th>
                <th className="r">值</th>
                <th className="r ledger-table__wide">原始值</th>
                <th className="ledger-table__wide">来源</th>
                <th className="ledger-table__wide">期间</th>
              </tr>
            </thead>
            {byCategory.map(([category, facts]) => (
              <tbody key={category}>
                <tr className="group-row">
                  <th colSpan={3}>{CATEGORY_LABELS[category] ?? category}</th>
                  <td colSpan={3} className="ledger-table__wide" />
                </tr>
                {facts.map(f => (
                  <tr key={f.factId} id={`fact-${f.factId}`}>
                    <td className="ledger-table__id">
                      <FactRef id={f.factId} />
                    </td>
                    <td className="ledger-table__label">{f.label}</td>
                    <td className="r num ledger-table__value">{factValue(f)}</td>
                    <td className="r mono muted ledger-table__wide">{Number.isInteger(f.value) ? f.value : f.value.toFixed(4)}</td>
                    <td className="ledger-table__wide">{sourceLabel(f.source)}</td>
                    <td className="mono ledger-table__wide">{f.period}</td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </Panel>
      </div>
    </FactProvider>
  );
}

// ---------- archived edition ----------

function ArchivedEdition({ date }: { date: string }) {
  const edition = useEdition(date);
  const factors = useSnapshot('factors');
  const weighted = useMemo(() => weightedFactors(factors.factorDefinitions, factors.opportunityBoard), [factors]);
  const m = edition.macroLatest;
  return (
    <div className="wrap page pulse">
      <div className="archive-banner" role="status">
        <span>
          归档 <b className="mono">{edition.editionDate}</b>
        </span>
        <Link to="/">最新一期 →</Link>
      </div>
      <PageHead title="今日脉搏">
        <span className="num">{fmtDate(edition.editionDate)}</span>
      </PageHead>
      <div className="tiles tiles--6">
        <Tile label="USD/BRL" value={fmtNumber(m.usdBrl, 4)} sub={<Delta value={m.usdBrlDeltaPct} good="none" />} />
        <Tile label="CNY/BRL" value={fmtNumber(m.cnyBrlEstimate, 4)} />
        <Tile label="Selic" value={fmtPct(m.selicPct)} />
        <Tile label="IPCA 月度" value={fmtPct(m.ipcaMonthlyPct)} />
        <Tile label="中国→巴西进口" value={`US$ ${fmtCompact(m.chinaImportTotalUsd)}`} sub={<Delta value={m.chinaImportMomPct} good="none" />} />
        <Tile label="来源正常" value={`${edition.healthSummary.okCount}/${edition.healthSummary.connectorCount}`} />
      </div>
      <div className="grid section">
        <Panel className="span-7" title="当期判断">
          <ol className="archive-insights">
            {edition.briefing.topInsights.map(i => (
              <li key={i.id}>
                <span className="signal__type">{signalOf(i.signalType).label}</span>
                <span>{i.title}</span>
              </li>
            ))}
          </ol>
        </Panel>
        <Panel className="span-5" title="当期综合机会分">
          <Board board={edition.topOpportunities} factors={weighted} />
        </Panel>
      </div>
    </div>
  );
}

export default function Pulse() {
  const { params } = useLocation();
  const manifest = useSnapshot('manifest');
  const requested = params.get('ed');
  if (!requested || requested === manifest.editionDate) return <LatestEdition />;
  // Only dates the manifest lists are fetched; a mistyped or expired link gets a plain answer, not a 404.
  if (!manifest.editions.some(e => e.date === requested)) {
    return (
      <LatestEdition
        notice={
          <div className="archive-banner" role="status">
            <span>
              没有 <b className="mono">{requested}</b> 这一期
            </span>
            <Link to="/">最新一期 →</Link>
          </div>
        }
      />
    );
  }
  return <ArchivedEdition date={requested} />;
}
