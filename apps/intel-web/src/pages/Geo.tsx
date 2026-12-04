import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useOverlay, useSnapshots } from '../app/data.tsx';
import { setParam, useLocation } from '../app/router.tsx';
import type { BrazilIncomeTier, FactorsSnapshot, PrivateGeoProfitRow } from '../data/contract.ts';
import { mergeGeoStates } from '../data/merge.ts';
import { fmtBrl, fmtCompact, fmtDate, fmtNumber, fmtPct, fmtSigned } from '../domain/format.ts';
import { difalPct } from '../domain/reference.ts';
import { Delta, PageHead, Panel, Tile } from '../ui/primitives.tsx';
import { BrazilMap, classFill, METRICS, useClasses, type MapState, type MetricKey } from './geo/BrazilMap.tsx';
import { CepScout } from './geo/CepScout.tsx';

const REGION_ZH: Record<string, string> = {
  Norte: '北部',
  Nordeste: '东北部',
  'Centro-Oeste': '中西部',
  Sudeste: '东南部',
  Sul: '南部',
};

const TIERS: BrazilIncomeTier[] = ['A', 'B', 'C', 'D', 'E'];
const TIER_STRENGTH: Record<BrazilIncomeTier, number> = { A: 92, B: 70, C: 48, D: 28, E: 12 };
const tierFill = (t: BrazilIncomeTier) => `color-mix(in oklab, var(--accent) ${TIER_STRENGTH[t]}%, var(--seq-low))`;

const AD_ACTION: Record<PrivateGeoProfitRow['adAction'], string> = {
  scale: '放量',
  hold: '维持',
  exclude: '排除',
  insufficient_data: '样本不足',
};

function TierBar({ counts }: { counts: Record<BrazilIncomeTier, number> }) {
  const total = TIERS.reduce((s, t) => s + counts[t], 0) || 1;
  return (
    <div className="tiers">
      <div className="tiers__bar" role="img" aria-label={TIERS.map(t => `${t} 层 ${counts[t]} 个`).join('，')}>
        {TIERS.map(t =>
          counts[t] ? (
            <span key={t} style={{ flexGrow: counts[t], background: tierFill(t) }} className={TIER_STRENGTH[t] >= 48 ? 'on' : ''}>
              {counts[t] / total >= 0.08 ? t : ''}
            </span>
          ) : null,
        )}
      </div>
      <ul className="tiers__legend">
        {TIERS.map(t => (
          <li key={t}>
            <i style={{ background: tierFill(t) }} />
            <b>{t}</b> <span className="num">{fmtNumber(counts[t])}</span>
            <span className="num muted">{fmtPct((counts[t] / total) * 100, 0)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function geoFactor(factors: FactorsSnapshot, name: string, code: string) {
  return factors.crossSections[name]?.find(r => r.entityType === 'region' && r.entityKey === code) ?? null;
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function PrivateGeo({ row, tenant }: { row: PrivateGeoProfitRow; tenant: string }) {
  const optional: Array<[string, string]> = [];
  if (row.deliverySuccessRatePct !== undefined) optional.push(['妥投率', fmtPct(row.deliverySuccessRatePct, 1)]);
  if (row.rtoRatePct !== undefined) optional.push(['拒收退回', fmtPct(row.rtoRatePct, 1)]);
  if (row.carrierLossRatePct !== undefined) optional.push(['丢件率', fmtPct(row.carrierLossRatePct, 2)]);
  if (row.avgTransitDays !== undefined) optional.push(['实际时效', `${fmtNumber(row.avgTransitDays, 1)} 天`]);
  if (row.freightToGmvPct !== undefined) optional.push(['运费 / GMV', fmtPct(row.freightToGmvPct, 1)]);
  if (row.icmsDifalPct !== undefined) optional.push(['DIFAL', fmtPct(row.icmsDifalPct, 1)]);
  if (row.primaryCarrier) optional.push(['主承运', row.primaryCarrier]);
  return (
    <div className="private-block">
      <h3>私域 · {tenant}</h3>
      <dl className="stat-grid stat-grid--4">
        <Stat label="订单">
          <span className="num">{fmtNumber(row.orderCount)}</span>
        </Stat>
        <Stat label="GMV">
          <span className="num">{fmtBrl(row.gmvBrl, 0)}</span>
        </Stat>
        <Stat label="净利率">
          <span className={`num ${row.netMarginPct >= 0 ? 'up' : 'down'}`}>{fmtPct(row.netMarginPct, 1)}</span>
        </Stat>
        <Stat label="退货率">
          <span className="num">{fmtPct(row.returnRatePct, 1)}</span>
        </Stat>
        <Stat label="单均运费">
          <span className="num">{fmtBrl(row.avgShippingBrl)}</span>
        </Stat>
        <Stat label="ROAS">
          <span className="num">{fmtNumber(row.roas, 2)}</span>
        </Stat>
        <Stat label="投放">
          <span className={`ad-action ad-action--${row.adAction}`}>{AD_ACTION[row.adAction]}</span>
        </Stat>
        {optional.map(([label, value]) => (
          <Stat key={label} label={label}>
            <span className="num">{value}</span>
          </Stat>
        ))}
      </dl>
    </div>
  );
}

function StatePanel({
  state,
  factors,
  nationalIncome,
  privateRow,
  tenant,
}: {
  state: MapState;
  factors: FactorsSnapshot;
  nationalIncome: number | null;
  privateRow: PrivateGeoProfitRow | null;
  tenant: string | null;
}) {
  const incomeFactor = geoFactor(factors, 'F_geo_income_index', state.stateCode);
  const poolFactor = geoFactor(factors, 'F_geo_addressable_pool', state.stateCode);
  const vsNational = state.avgIncomeBrl !== null && nationalIncome ? ((state.avgIncomeBrl - nationalIncome) / nationalIncome) * 100 : null;
  const freight = state.freight;
  const difal = freight ? difalPct(freight) : null;
  return (
    <section className="panel state-panel" aria-live="polite">
      <header className="state-panel__head">
        <span className="state-panel__code mono">{state.stateCode}</span>
        <div>
          <h2>{state.stateName}</h2>
          <span className="muted">{REGION_ZH[state.macroRegion] ?? state.macroRegion}</span>
        </div>
      </header>

      <dl className="stat-grid stat-grid--2">
        <Stat label="人均月收入">
          <span className="fig big">R$ {fmtNumber(state.avgIncomeBrl)}</span>
          <span className="small">
            全国 <Delta value={vsNational} digits={0} />
          </span>
        </Stat>
        <Stat label="收入排名">
          <span className="fig big">#{state.incomeRank}</span>
          <span className="small num muted">/ 27</span>
        </Stat>
        <Stat label="人口">
          <span className="num">{fmtCompact(state.population)}</span>
          <span className="small num muted">{fmtPct(state.populationSharePct, 1)}</span>
        </Stat>
        <Stat label="月度收入池">
          <span className="num">R$ {fmtCompact(state.geoAddressablePool === null ? null : 10 ** state.geoAddressablePool)}</span>
          <span className="small num muted">{fmtNumber(state.municipalityCount)} 市镇</span>
        </Stat>
      </dl>

      {freight ? (
        <>
          <h3>物流与税 · 自 SP</h3>
          <dl className="stat-grid stat-grid--5">
            <Stat label="运费系数">
              <span className="num">×{fmtNumber(freight.relativeFreightMultiplier, 2)}</span>
            </Stat>
            <Stat label="时效">
              <span className="num">
                {freight.typicalTransitDaysMin}–{freight.typicalTransitDaysMax} 天
              </span>
            </Stat>
            <Stat label="州际 ICMS">
              <span className="num">{freight.interstateIcmsFromSpPct === null ? '—' : `${freight.interstateIcmsFromSpPct}%`}</span>
            </Stat>
            <Stat label="州内 ICMS">
              <span className="num">{fmtNumber(freight.internalIcmsPct, 1)}%</span>
            </Stat>
            <Stat label="DIFAL">
              <span className="num">{difal === null ? '—' : `${fmtNumber(difal, 1)} pp`}</span>
            </Stat>
          </dl>
        </>
      ) : null}

      <h3>市镇收入层级</h3>
      <TierBar counts={state.tierCounts} />

      <h3>地域因子</h3>
      <dl className="stat-grid stat-grid--2">
        <Stat label="收入指数">
          <span className="num">{incomeFactor ? `z ${fmtSigned(incomeFactor.zscore)} · P${fmtNumber(incomeFactor.rankPct, 0)}` : '—'}</span>
        </Stat>
        <Stat label="可触达消费池">
          <span className="num">{poolFactor ? `z ${fmtSigned(poolFactor.zscore)} · P${fmtNumber(poolFactor.rankPct, 0)}` : '—'}</span>
        </Stat>
      </dl>

      <h3>人口前列市镇</h3>
      <table className="data-table muni">
        <thead>
          <tr>
            <th>市镇</th>
            <th className="r">人口</th>
            <th className="r">月收入</th>
            <th className="r">层级</th>
          </tr>
        </thead>
        <tbody>
          {state.topMunicipalities.map(m => (
            <tr key={m.ibgeCode}>
              <td>{m.name}</td>
              <td className="r num">{fmtCompact(m.population)}</td>
              <td className="r num">{fmtBrl(m.avgIncomeBrl, 0)}</td>
              <td className="r">
                <span className={`tier tier--${m.incomeTier ?? 'na'}`}>{m.incomeTier ?? '—'}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {privateRow && tenant ? <PrivateGeo row={privateRow} tenant={tenant} /> : null}
    </section>
  );
}

export default function Geo() {
  const [geo, factors, reference] = useSnapshots('geoStates', 'factors', 'reference');
  const { overlay } = useOverlay();
  const { params } = useLocation();
  const [metric, setMetric] = useState<MetricKey>('income');
  const [hover, setHover] = useState<string | null>(null);
  const states = useMemo<MapState[]>(() => {
    const freight = new Map(reference.stateFreight.map(f => [f.stateCode, f]));
    return geo.states.map(s => ({ ...s, freight: freight.get(s.stateCode) ?? null }));
  }, [geo, reference]);
  const requested = params.get('uf')?.toUpperCase();
  const selected = states.some(s => s.stateCode === requested) ? requested! : 'SP';
  const state = states.find(s => s.stateCode === selected)!;
  const merged = useMemo(() => mergeGeoStates(geo.states, overlay), [geo, overlay]);
  const privateRow = merged.find(m => m.join.stateCode === selected)?.privateGeoProfit ?? null;
  const { breaks, classOf } = useClasses(states, metric);
  const def = METRICS[metric];
  const ranking = [...states].sort((a, b) => (def.value(b) ?? -Infinity) - (def.value(a) ?? -Infinity));
  const maxValue = Math.max(...ranking.map(s => def.value(s) ?? 0), 1);
  const select = useCallback((code: string) => setParam('uf', code, { replace: true }), []);

  const national = useMemo(() => {
    const tiers = Object.fromEntries(TIERS.map(t => [t, 0])) as Record<BrazilIncomeTier, number>;
    for (const s of geo.states) for (const t of TIERS) tiers[t] += s.tierCounts[t];
    const byIncome = [...geo.states].filter(s => s.avgIncomeBrl !== null).sort((a, b) => b.avgIncomeBrl! - a.avgIncomeBrl!);
    const freight = [...reference.stateFreight].sort((a, b) => a.relativeFreightMultiplier - b.relativeFreightMultiplier);
    return {
      tiers,
      top: byIncome[0],
      bottom: byIncome.at(-1),
      cheapest: freight[0],
      dearest: freight.at(-1),
      transitMin: Math.min(...reference.stateFreight.map(f => f.typicalTransitDaysMin)),
      transitMax: Math.max(...reference.stateFreight.map(f => f.typicalTransitDaysMax)),
    };
  }, [geo, reference]);

  return (
    <div className="wrap page geo">
      <PageHead title="消费力地图">
        <span className="chip">IBGE 2022</span>
        <span className="num">{fmtDate(geo.editionDate)}</span>
      </PageHead>

      <div className="tiles tiles--6">
        <Tile label="人口" value={fmtCompact(geo.brazilTotals.population)} sub={<span className="num">27 个联邦单位</span>} />
        <Tile label="市镇" value={fmtNumber(geo.brazilTotals.municipalities)} sub={<span className="num">A+B {fmtNumber(national.tiers.A + national.tiers.B)}</span>} />
        <Tile label="人均月收入" value={`R$ ${fmtNumber(geo.brazilTotals.avgIncomeBrl)}`} sub="人口加权" />
        <Tile
          label="州间收入差"
          value={national.top && national.bottom ? `×${fmtNumber(national.top.avgIncomeBrl! / national.bottom.avgIncomeBrl!, 1)}` : '—'}
          sub={
            <span className="num">
              {national.top?.stateCode} {fmtBrl(national.top?.avgIncomeBrl, 0)} · {national.bottom?.stateCode} {fmtBrl(national.bottom?.avgIncomeBrl, 0)}
            </span>
          }
        />
        <Tile
          label="运费系数"
          value={`×${fmtNumber(national.cheapest?.relativeFreightMultiplier, 2)}–${fmtNumber(national.dearest?.relativeFreightMultiplier, 2)}`}
          sub={
            <span className="num">
              {national.cheapest?.stateCode} → {national.dearest?.stateCode}
            </span>
          }
        />
        <Tile label="陆运时效" value={`${national.transitMin}–${national.transitMax} 天`} sub="自 SP" />
      </div>

      <Panel title="全国市镇收入层级" meta={<span className="num">n={fmtNumber(geo.brazilTotals.municipalities)}</span>}>
        <TierBar counts={national.tiers} />
      </Panel>

      <CepScout geo={geo} onLocate={select} />

      <div className="grid geo__body">
        <section className="panel span-7 geo__map-col">
          <div className="metric-switch" role="radiogroup" aria-label="地图指标">
            {(Object.keys(METRICS) as MetricKey[]).map(key => (
              <button key={key} type="button" role="radio" aria-checked={metric === key} onClick={() => setMetric(key)}>
                {METRICS[key].label}
              </button>
            ))}
          </div>
          <BrazilMap states={states} metric={metric} selected={selected} highlight={hover} onSelect={select} onHover={setHover} />
          <div className="map-legend">
            <span className="num muted">{def.unit}</span>
            <ol>
              {breaks.map((b, k) => (
                <li key={k}>
                  <i style={{ background: classFill(k, def.tone) }} />
                  <span className="num">
                    {def.format(b.min)}
                    {b.max !== b.min ? ` – ${def.format(b.max)}` : ''}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </section>
        <div className="span-5">
          <StatePanel state={state} factors={factors} nationalIncome={geo.brazilTotals.avgIncomeBrl} privateRow={privateRow} tenant={overlay?.tenantLabel ?? null} />
        </div>
      </div>

      <Panel title={`${def.label}排名`} meta={<span className="num">{def.unit}</span>}>
        <ol className="ranking">
          {ranking.map((s, i) => {
            const v = def.value(s);
            return (
              <li key={s.stateCode} data-selected={s.stateCode === selected} data-hover={s.stateCode === hover}>
                <button type="button" onClick={() => select(s.stateCode)} onMouseEnter={() => setHover(s.stateCode)} onMouseLeave={() => setHover(null)}>
                  <span className="ranking__no num">{i + 1}</span>
                  <span className="ranking__code mono">{s.stateCode}</span>
                  <span className="ranking__name">{s.stateName}</span>
                  <span className="ranking__bar" aria-hidden="true">
                    <span style={{ width: `${((v ?? 0) / maxValue) * 100}%`, background: classFill(classOf.get(s.stateCode) ?? 0, def.tone) }} />
                  </span>
                  <span className="ranking__value num">{def.format(v)}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </Panel>
    </div>
  );
}
