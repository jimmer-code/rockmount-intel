import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useOverlay, useSnapshots } from '../app/data.tsx';
import { setParam, useLocation } from '../app/router.tsx';
import { useSimulatorState } from '../app/simulatorState.tsx';
import type { BrazilIncomeTier, BrazilMacroRegion, BrazilUfCode, PrivateGeoProfitRow } from '../data/contract.ts';
import { mergeGeoStates } from '../data/merge.ts';
import { fmtBrl, fmtCompact, fmtDate, fmtNumber, fmtPct } from '../domain/format.ts';
import {
  computeCepProfit,
  computeGeoProfitMap,
  formatAdExclusionList,
  WAREHOUSE_ORIGINS,
  type GeoStateProfitRow,
  type WarehouseOriginUf,
} from '../domain/geoProfit.ts';
import { STATE_INTERNAL_ICMS_PCT } from '../domain/reference.ts';
import { SALES_CHANNELS } from '../domain/unitEconomics.ts';
import { useI18n, type I18nKey, type Locale, type Translate } from '../i18n/index.tsx';
import { Delta, PageHead, Panel, Tile } from '../ui/primitives.tsx';
import { BrazilMap, classFill, METRIC_ORDER, METRICS, PROFIT_CLASSES, useClasses, type MapState, type MetricKey } from './geo/BrazilMap.tsx';
import { CepScout } from './geo/CepScout.tsx';
import { CHANNEL_NAME, resolveCnyBrl, resolveFx, TAX_KINDS, type SimState, type TaxKind } from './simulator/model.ts';

const REGION_KEY: Record<BrazilMacroRegion, I18nKey> = {
  Norte: 'geo.region.Norte',
  Nordeste: 'geo.region.Nordeste',
  'Centro-Oeste': 'geo.region.CentroOeste',
  Sudeste: 'geo.region.Sudeste',
  Sul: 'geo.region.Sul',
};

const TAX_LABEL: Record<TaxKind, I18nKey> = {
  local_simples: 'tax.simples',
  local_lucro_presumido: 'tax.presumido',
  local_lucro_real: 'tax.real',
  remessa_conforme: 'tax.remessa',
};

const HEALTH_KEY: Record<GeoStateProfitRow['health'], I18nKey> = {
  loss: 'geo.health.loss',
  risk: 'geo.health.risk',
  healthy: 'geo.health.healthy',
};

const AD_ACTION: Record<PrivateGeoProfitRow['adAction'], I18nKey> = {
  scale: 'geo.private.scale',
  hold: 'geo.private.hold',
  exclude: 'geo.private.exclude',
  insufficient_data: 'geo.private.insufficient',
};

const TIERS: BrazilIncomeTier[] = ['A', 'B', 'C', 'D', 'E'];
const TIER_STRENGTH: Record<BrazilIncomeTier, number> = { A: 92, B: 70, C: 48, D: 28, E: 12 };
const tierFill = (t: BrazilIncomeTier) => `color-mix(in oklab, var(--accent) ${TIER_STRENGTH[t]}%, var(--seq-low))`;

const isWarehouse = (uf: string): uf is WarehouseOriginUf => (WAREHOUSE_ORIGINS as readonly string[]).includes(uf);

function TierBar({ counts }: { counts: Record<BrazilIncomeTier, number> }) {
  const { locale, t } = useI18n();
  const total = TIERS.reduce((s, tier) => s + counts[tier], 0) || 1;
  return (
    <div className="tiers">
      <div className="tiers__bar" role="img" aria-label={TIERS.map(tier => t('geo.tierAria', { tier, count: counts[tier] })).join(' · ')}>
        {TIERS.map(tier =>
          counts[tier] ? (
            <span key={tier} style={{ flexGrow: counts[tier], background: tierFill(tier) }} className={TIER_STRENGTH[tier] >= 48 ? 'on' : ''}>
              {counts[tier] / total >= 0.08 ? tier : ''}
            </span>
          ) : null,
        )}
      </div>
      <ul className="tiers__legend">
        {TIERS.map(tier => (
          <li key={tier}>
            <i style={{ background: tierFill(tier) }} />
            <b>{tier}</b> <span className="num">{fmtNumber(counts[tier], 0, locale)}</span>
            <span className="num muted">{fmtPct((counts[tier] / total) * 100, 0, locale)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const transitText = (row: { transitDaysMin: number; transitDaysMax: number }, t: Translate) =>
  t('geo.days', { min: row.transitDaysMin, max: row.transitDaysMax });

function healthClass(health: GeoStateProfitRow['health']): string {
  return health === 'healthy' ? 'sim-pos' : health === 'risk' ? 'geo-risk' : 'sim-neg';
}

// ---------- scenario bar ----------

function ScenarioBar({
  state,
  set,
  originUf,
  originFallback,
}: {
  state: SimState;
  set: (patch: Partial<SimState>) => void;
  originUf: WarehouseOriginUf;
  originFallback: boolean;
}) {
  const { locale, t } = useI18n();
  return (
    <section className="panel geo-bar" aria-label={t('geo.bar.label')}>
      <div className="geo-bar__group">
        <span className="geo-bar__label">{t('geo.bar.warehouse')}</span>
        <div className="sim-pills" role="radiogroup" aria-label={t('geo.bar.warehouse')}>
          {WAREHOUSE_ORIGINS.map(uf => (
            <button key={uf} type="button" role="radio" aria-checked={state.originUf === uf} onClick={() => set({ originUf: uf })}>
              <b className="mono">{uf}</b>
            </button>
          ))}
        </div>
      </div>
      <div className="geo-bar__group">
        <label className="geo-bar__label" htmlFor="geo-price">
          {t('in.price')}
        </label>
        <span className="sim-field__input geo-bar__price">
          <input
            id="geo-price"
            type="number"
            inputMode="decimal"
            min={0}
            step={0.1}
            value={state.sellingPriceBrl}
            onChange={event => set({ sellingPriceBrl: Math.max(0, Number(event.target.value) || 0) })}
          />
          <span className="sim-field__unit">R$</span>
        </span>
      </div>
      <div className="geo-bar__group">
        <span className="geo-bar__label">{t('in.channel')}</span>
        <div className="sim-pills" role="radiogroup" aria-label={t('in.channel')}>
          {SALES_CHANNELS.map(channel => (
            <button key={channel} type="button" role="radio" aria-checked={state.channel === channel} onClick={() => set({ channel })}>
              {CHANNEL_NAME[channel]}
            </button>
          ))}
        </div>
      </div>
      <div className="geo-bar__group">
        <span className="geo-bar__label">{t('in.tax')}</span>
        <div className="sim-pills" role="radiogroup" aria-label={t('in.tax')}>
          {TAX_KINDS[state.mode].map(kind => (
            <button
              key={kind}
              type="button"
              role="radio"
              aria-checked={state.taxKind === kind}
              onClick={() => set(kind === 'remessa_conforme' ? { taxKind: kind, channel: 'shopee_br' } : { taxKind: kind })}
            >
              {t(TAX_LABEL[kind])}
            </button>
          ))}
        </div>
        {state.taxKind === 'local_lucro_presumido' ? (
          <div className="sim-seg" role="radiogroup" aria-label={t('in.goodsOrigin')}>
            {(['imported', 'domestic'] as const).map(goodsOrigin => (
              <button key={goodsOrigin} type="button" role="radio" aria-checked={state.goodsOrigin === goodsOrigin} onClick={() => set({ goodsOrigin })}>
                {t(goodsOrigin === 'imported' ? 'in.goodsImported' : 'in.goodsDomestic')}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {originFallback ? (
        <p className="geo-bar__warn small" role="status">
          {t('geo.bar.originFallback', { simOrigin: state.originUf, fallback: originUf })}
        </p>
      ) : null}
      <p className="geo-bar__note muted small">
        {state.taxKind === 'local_simples'
          ? t('geo.bar.simplesNote', { pct: fmtPct(state.simplesRatePct, 1, locale) })
          : t('geo.bar.syncNote')}
      </p>
    </section>
  );
}

// ---------- red-card ad exclusion ----------

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers and non-secure origins have no async clipboard; fall back to a hidden textarea.
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

function RedCardPanel({ excluded, locale, onSelect }: { excluded: readonly GeoStateProfitRow[]; locale: Locale; onSelect: (uf: string) => void }) {
  const { t } = useI18n();
  const [copy, setCopy] = useState<'idle' | 'done' | 'failed'>('idle');
  const sorted = useMemo(() => [...excluded].sort((a, b) => a.netProfitBrl - b.netProfitBrl), [excluded]);

  useEffect(() => {
    if (copy === 'idle') return;
    const timer = window.setTimeout(() => setCopy('idle'), 2400);
    return () => window.clearTimeout(timer);
  }, [copy]);

  const onCopy = async () => setCopy((await copyText(formatAdExclusionList(sorted, locale))) ? 'done' : 'failed');

  return (
    <section className="panel redcard" aria-label={t('geo.red.title')}>
      <header className="panel__head">
        <h2>{t('geo.red.title')}</h2>
        <span className="panel__meta num">{t('geo.red.count', { count: sorted.length })}</span>
      </header>
      {sorted.length === 0 ? (
        <p className="redcard__ok" role="status">
          {t('geo.red.allHealthy')}
        </p>
      ) : (
        <div className="table-scroll redcard__scroll">
          <table className="data-table redcard__table">
            <thead>
              <tr>
                <th>UF</th>
                <th className="r">{t('geo.net')}</th>
                <th className="r">{t('geo.margin')}</th>
                <th className="r">DIFAL</th>
                <th className="r">{t('geo.freight')}</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map(row => (
                <tr key={row.stateCode} data-health={row.health} onClick={() => onSelect(row.stateCode)}>
                  <td>
                    <button type="button" className="link-btn redcard__state">
                      <b className="mono">{row.stateCode}</b> <span>{row.stateName}</span>
                    </button>
                  </td>
                  <td className={`r num ${healthClass(row.health)}`}>{fmtBrl(row.netProfitBrl, 2, locale)}</td>
                  <td className={`r num ${healthClass(row.health)}`}>{fmtPct(row.netMarginPct, 1, locale)}</td>
                  <td className="r num">{fmtPct(row.difalPct, 1, locale)}</td>
                  <td className="r num">{fmtBrl(row.estimatedFreightBrl, 2, locale)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="redcard__actions">
        <button type="button" className={`btn ${sorted.length ? 'btn--alert' : ''}`} onClick={() => void onCopy()}>
          {copy === 'done' ? t('geo.red.copied') : copy === 'failed' ? t('geo.red.copyFailed') : t('geo.red.copy')}
        </button>
        <span className="muted small" role="status" aria-live="polite">
          {copy === 'done' ? t('geo.red.copiedHint') : ''}
        </span>
      </div>
    </section>
  );
}

// ---------- selected state ----------

function PrivateGeo({ row, tenant }: { row: PrivateGeoProfitRow; tenant: string }) {
  const { locale, t } = useI18n();
  const optional: Array<[string, string]> = [];
  if (row.deliverySuccessRatePct !== undefined) optional.push([t('geo.private.delivery'), fmtPct(row.deliverySuccessRatePct, 1, locale)]);
  if (row.rtoRatePct !== undefined) optional.push([t('geo.private.rto'), fmtPct(row.rtoRatePct, 1, locale)]);
  if (row.carrierLossRatePct !== undefined) optional.push([t('geo.private.lost'), fmtPct(row.carrierLossRatePct, 2, locale)]);
  if (row.avgTransitDays !== undefined) optional.push([t('geo.private.transit'), `${fmtNumber(row.avgTransitDays, 1, locale)} d`]);
  if (row.freightToGmvPct !== undefined) optional.push([t('geo.private.freightGmv'), fmtPct(row.freightToGmvPct, 1, locale)]);
  if (row.icmsDifalPct !== undefined) optional.push(['DIFAL', fmtPct(row.icmsDifalPct, 1, locale)]);
  if (row.primaryCarrier) optional.push([t('geo.private.carrier'), row.primaryCarrier]);
  return (
    <div className="private-block">
      <h3>{t('geo.private.title', { tenant })}</h3>
      <dl className="stat-grid stat-grid--4">
        <Stat label={t('geo.private.orders')}>
          <span className="num">{fmtNumber(row.orderCount, 0, locale)}</span>
        </Stat>
        <Stat label="GMV">
          <span className="num">{fmtBrl(row.gmvBrl, 0, locale)}</span>
        </Stat>
        <Stat label={t('geo.margin')}>
          <span className={`num ${row.netMarginPct >= 0 ? 'sim-pos' : 'sim-neg'}`}>{fmtPct(row.netMarginPct, 1, locale)}</span>
        </Stat>
        <Stat label={t('in.returnRate')}>
          <span className="num">{fmtPct(row.returnRatePct, 1, locale)}</span>
        </Stat>
        <Stat label={t('geo.private.shipping')}>
          <span className="num">{fmtBrl(row.avgShippingBrl, 2, locale)}</span>
        </Stat>
        <Stat label="ROAS">
          <span className="num">{fmtNumber(row.roas, 2, locale)}</span>
        </Stat>
        <Stat label={t('geo.private.ads')}>
          <span className={`ad-action ad-action--${row.adAction}`}>{t(AD_ACTION[row.adAction])}</span>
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
  originUf,
  nationalIncome,
  privateRow,
  tenant,
}: {
  state: MapState;
  originUf: WarehouseOriginUf;
  nationalIncome: number | null;
  privateRow: PrivateGeoProfitRow | null;
  tenant: string | null;
}) {
  const { locale, t } = useI18n();
  const vsNational = state.avgIncomeBrl !== null && nationalIncome ? ((state.avgIncomeBrl - nationalIncome) / nationalIncome) * 100 : null;
  const profit = state.profit;
  const internalIcms = STATE_INTERNAL_ICMS_PCT[state.stateCode as BrazilUfCode] ?? null;
  return (
    <section className="panel state-panel" aria-live="polite">
      <header className="state-panel__head">
        <span className="state-panel__code mono">{state.stateCode}</span>
        <div>
          <h2>{state.stateName}</h2>
          <span className="muted">{t(REGION_KEY[state.macroRegion])}</span>
        </div>
        {profit ? <span className={`geo-health geo-health--${profit.health}`}>{t(HEALTH_KEY[profit.health])}</span> : null}
      </header>

      {profit ? (
        <>
          <dl className="stat-grid stat-grid--2 state-panel__profit">
            <Stat label={t('geo.state.netProfit')}>
              <span className={`fig big ${healthClass(profit.health)}`}>{fmtBrl(profit.netProfitBrl, 2, locale)}</span>
            </Stat>
            <Stat label={t('geo.margin')}>
              <span className={`fig big ${healthClass(profit.health)}`}>{fmtPct(profit.netMarginPct, 1, locale)}</span>
            </Stat>
          </dl>
          <h3>{t('geo.state.logistics', { origin: originUf })}</h3>
          <dl className="stat-grid stat-grid--4">
            <Stat label={t('geo.freight')}>
              <span className="num">{fmtBrl(profit.estimatedFreightBrl, 2, locale)}</span>
              <span className="small num muted">×{fmtNumber(profit.freightMultiplier, 2, locale)}</span>
            </Stat>
            <Stat label={t('geo.transit')}>
              <span className="num">{transitText(profit, t)}</span>
            </Stat>
            <Stat label={t('geo.state.interstate')}>
              <span className="num">{profit.interstateIcmsPct === null ? t('geo.state.intrastate') : `${profit.interstateIcmsPct}%`}</span>
              <span className="small num muted">{internalIcms === null ? '' : t('geo.state.internal', { pct: fmtPct(internalIcms, 1, locale) })}</span>
            </Stat>
            <Stat label="DIFAL">
              <span className="num">{fmtPct(profit.difalPct, 1, locale)}</span>
            </Stat>
          </dl>
        </>
      ) : (
        <p className="muted small">{t('geo.state.noProfit')}</p>
      )}

      <h3>{t('geo.state.demand')}</h3>
      <dl className="stat-grid stat-grid--2">
        <Stat label={t('geo.metric.income')}>
          <span className="num">{fmtBrl(state.avgIncomeBrl, 0, locale)}</span>
          <span className="small">
            {t('geo.state.vsNational')} <Delta value={vsNational} digits={0} /> · #{state.incomeRank}/27
          </span>
        </Stat>
        <Stat label={t('geo.metric.population')}>
          <span className="num">{fmtCompact(state.population, locale)}</span>
          <span className="small num muted">
            {fmtPct(state.populationSharePct, 1, locale)} · {t('geo.state.municipalities', { count: fmtNumber(state.municipalityCount, 0, locale) })}
          </span>
        </Stat>
      </dl>

      <h3>{t('geo.state.tiers')}</h3>
      <TierBar counts={state.tierCounts} />

      <h3>{t('geo.state.topMunis')}</h3>
      <div className="table-scroll">
        <table className="data-table muni">
          <thead>
            <tr>
              <th>{t('geo.state.muni')}</th>
              <th className="r">{t('geo.metric.population')}</th>
              <th className="r">{t('geo.state.muniIncome')}</th>
              <th className="r">{t('geo.state.tier')}</th>
            </tr>
          </thead>
          <tbody>
            {state.topMunicipalities.map(m => (
              <tr key={m.ibgeCode}>
                <td>{m.name}</td>
                <td className="r num">{fmtCompact(m.population, locale)}</td>
                <td className="r num">{fmtBrl(m.avgIncomeBrl, 0, locale)}</td>
                <td className="r">
                  <span className={`tier tier--${m.incomeTier ?? 'na'}`}>{m.incomeTier ?? '—'}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {privateRow && tenant ? <PrivateGeo row={privateRow} tenant={tenant} /> : null}
    </section>
  );
}

// ---------- page ----------

export default function Geo() {
  const [geo, reference, macro] = useSnapshots('geoStates', 'reference', 'macro');
  const { overlay } = useOverlay();
  const { params } = useLocation();
  const { locale, t } = useI18n();
  const [metric, setMetric] = useState<MetricKey>('profit');
  const [hover, setHover] = useState<string | null>(null);

  const usdBrl = macro.latest.usdBrl;
  const fx = useMemo(() => resolveFx(macro.latest), [macro]);
  const { state: sim, set } = useSimulatorState(resolveCnyBrl(fx));
  const originUf: WarehouseOriginUf = isWarehouse(sim.originUf) ? sim.originUf : 'SP';
  const originFallback = !isWarehouse(sim.originUf);

  const summary = useMemo(
    () => computeGeoProfitMap({ originUf, stateFreightRows: reference.stateFreight, simState: sim, fx, usdBrl }),
    [originUf, reference, sim, fx, usdBrl],
  );

  const states = useMemo<MapState[]>(() => {
    const freight = new Map(reference.stateFreight.map(f => [f.stateCode, f]));
    const profit = new Map(summary.rows.map(r => [r.stateCode, r]));
    return geo.states.map(s => ({ ...s, freight: freight.get(s.stateCode) ?? null, profit: profit.get(s.stateCode as BrazilUfCode) ?? null }));
  }, [geo, reference, summary]);

  const requested = params.get('uf')?.toUpperCase();
  const selected = states.some(s => s.stateCode === requested) ? requested! : originUf;
  const state = states.find(s => s.stateCode === selected) ?? states[0]!;
  const merged = useMemo(() => mergeGeoStates(geo.states, overlay), [geo, overlay]);
  const privateRow = merged.find(m => m.join.stateCode === selected)?.privateGeoProfit ?? null;
  const { breaks, classOf } = useClasses(states, metric);
  const def = METRICS[metric];
  const ranking = [...states].sort((a, b) => (def.value(b) ?? -Infinity) - (def.value(a) ?? -Infinity));
  const maxValue = Math.max(...ranking.map(s => Math.abs(def.value(s) ?? 0)), 0.01);
  const select = useCallback((code: string) => setParam('uf', code, { replace: true }), []);
  const cepProfit = useCallback(
    (uf: string) => computeCepProfit(uf as BrazilUfCode, originUf, reference.stateFreight, sim, fx, usdBrl),
    [originUf, reference, sim, fx, usdBrl],
  );
  const unit = t(def.unit, { origin: originUf });

  return (
    <div className="wrap page geo">
      <PageHead title={t('nav.geo')}>
        <span className="chip">
          {originFallback
            ? t('geo.head.originFallback', { fallback: originUf, simOrigin: sim.originUf })
            : t('geo.head.origin', { origin: originUf })}
        </span>
        <span className="num">IBGE 2022 · {fmtDate(geo.editionDate, locale)}</span>
      </PageHead>

      <ScenarioBar state={sim} set={set} originUf={originUf} originFallback={originFallback} />

      {summary.rows.length === 0 ? (
        <p className="failure" role="alert">
          {t('sim.missingFx')}
        </p>
      ) : null}

      <div className="tiles tiles--4">
        <Tile
          label={t('geo.tile.healthy')}
          value={<span className="sim-pos">{summary.rows.length - summary.lossCount - summary.riskCount}</span>}
          sub={<span className="num muted">/ {summary.rows.length}</span>}
        />
        <Tile
          label={t('geo.tile.redCard')}
          value={<span className={summary.lossCount ? 'sim-neg' : summary.riskCount ? 'geo-risk' : ''}>{summary.lossCount + summary.riskCount}</span>}
          sub={<span className="num muted">{t('geo.tile.redCardSub', { loss: summary.lossCount, risk: summary.riskCount })}</span>}
        />
        <Tile
          label={t('geo.tile.avg')}
          value={fmtBrl(summary.avgNetProfitBrl, 2, locale)}
          sub={<span className="num muted">{t('geo.tile.avgSub', { price: fmtBrl(sim.sellingPriceBrl, 2, locale), channel: CHANNEL_NAME[sim.channel] })}</span>}
        />
        <Tile
          label={t('geo.tile.spread')}
          value={
            summary.bestState && summary.worstState ? (
              <span className="num">
                {summary.bestState.stateCode} → {summary.worstState.stateCode}
              </span>
            ) : (
              '—'
            )
          }
          sub={
            <span className="num muted">
              {fmtBrl(summary.bestState?.netProfitBrl, 2, locale)} · {fmtBrl(summary.worstState?.netProfitBrl, 2, locale)}
            </span>
          }
        />
      </div>

      <CepScout geo={geo} onLocate={select} profitOf={cepProfit} />

      <div className="grid geo__body">
        <section className="panel span-7 geo__map-col">
          <div className="metric-switch" role="radiogroup" aria-label={t('geo.metric.label')}>
            {METRIC_ORDER.map(key => (
              <button key={key} type="button" role="radio" aria-checked={metric === key} onClick={() => setMetric(key)}>
                {t(METRICS[key].label)}
              </button>
            ))}
          </div>
          <BrazilMap states={states} metric={metric} selected={selected} highlight={hover} onSelect={select} onHover={setHover} />
          <div className="map-legend">
            <span className="num muted">{unit}</span>
            <ol>
              {metric === 'profit'
                ? PROFIT_CLASSES.map(c => (
                    <li key={c.key}>
                      <i style={{ background: c.fill }} />
                      <span className="num">{t(c.key)}</span>
                    </li>
                  ))
                : breaks.map((b, k) => (
                    <li key={k}>
                      <i style={{ background: classFill(k, def.tone) }} />
                      <span className="num">
                        {def.format(b.min, locale)}
                        {b.max !== b.min ? ` – ${def.format(b.max, locale)}` : ''}
                      </span>
                    </li>
                  ))}
            </ol>
          </div>
        </section>
        <div className="span-5 geo__side">
          <RedCardPanel excluded={summary.excludedStates} locale={locale} onSelect={select} />
          <StatePanel state={state} originUf={originUf} nationalIncome={geo.brazilTotals.avgIncomeBrl} privateRow={privateRow} tenant={overlay?.tenantLabel ?? null} />
        </div>
      </div>

      <Panel title={t('geo.ranking', { metric: t(def.label) })} meta={<span className="num">{unit}</span>}>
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
                    <span style={{ width: `${(Math.abs(v ?? 0) / maxValue) * 100}%`, background: classFill(classOf.get(s.stateCode) ?? 0, def.tone) }} />
                  </span>
                  <span className="ranking__value num">{def.format(v, locale)}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </Panel>
    </div>
  );
}
