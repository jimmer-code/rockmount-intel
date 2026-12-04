import { useEffect, useMemo, useState } from 'react';
import { useOverlay, useSnapshots } from '../app/data.tsx';
import { setParam, useLocation } from '../app/router.tsx';
import type { BrazilPlatformFeeBenchmark, BrazilReferenceSnapshot, CategoryPriceBand, CommerceChannel } from '../data/contract.ts';
import { simulatorPrefill } from '../data/merge.ts';
import { fmtBrl, fmtNumber, fmtPct, fmtShortDate } from '../domain/format.ts';
import { percentileInBand } from '../domain/priceBand.ts';
import { computeUnitEconomics, THIN_MARGIN_PCT, type FxBasis, type MarginHealth, type UnitEconomicsResult } from '../domain/unitEconomics.ts';
import { BandChart, bandRows } from '../ui/BandChart.tsx';
import { Bar, PageHead, Panel, StatusIcon, Tile } from '../ui/primitives.tsx';

interface Assumptions {
  usdCny: number;
  purchaseCostRmb: number;
  firstMileRmb: number;
  dutyPct: number;
  lastMileBrl: number;
  affiliateCommissionPct: number;
  platformFeePct: number;
  platformFixedFeeBrl: number;
  returnRatePct: number;
  sellingPriceBrl: number;
}

type FieldKey = Exclude<keyof Assumptions, 'usdCny' | 'sellingPriceBrl'>;
// Where an untouched value came from: a round example, a published reference, or the private overlay.
type Origin = '示例' | '参考' | '私域';

const EXAMPLES: Omit<Assumptions, 'sellingPriceBrl' | 'platformFeePct' | 'platformFixedFeeBrl' | 'dutyPct'> = {
  usdCny: 7.1,
  purchaseCostRmb: 12,
  firstMileRmb: 8,
  lastMileBrl: 7,
  affiliateCommissionPct: 15,
  returnRatePct: 5,
};

const GROUPS: ReadonlyArray<{ title: string; fields: ReadonlyArray<{ key: FieldKey; label: string; unit: string; max: number; step: number }> }> = [
  {
    title: '货与物流',
    fields: [
      { key: 'purchaseCostRmb', label: '采购', unit: '¥/件', max: 300, step: 0.5 },
      { key: 'firstMileRmb', label: '头程', unit: '¥/件', max: 120, step: 0.5 },
      { key: 'dutyPct', label: '进口税费', unit: '%', max: 120, step: 0.5 },
      { key: 'lastMileBrl', label: '尾程 · SP', unit: 'R$/件', max: 80, step: 0.5 },
    ],
  },
  {
    title: '渠道费用',
    fields: [
      { key: 'affiliateCommissionPct', label: '达人佣金', unit: '%', max: 60, step: 0.5 },
      { key: 'platformFeePct', label: '平台佣金', unit: '%', max: 40, step: 0.5 },
      { key: 'platformFixedFeeBrl', label: '平台固定费', unit: 'R$/件', max: 40, step: 0.25 },
    ],
  },
  {
    title: '风险',
    fields: [{ key: 'returnRatePct', label: '退货率', unit: '%', max: 60, step: 0.5 }],
  },
];

const HEALTH: Record<MarginHealth, { label: string; status: 'ok' | 'partial' | 'error' }> = {
  healthy: { label: '利润健康', status: 'ok' },
  thin: { label: `净利率 < ${THIN_MARGIN_PCT}%`, status: 'partial' },
  loss: { label: '每单亏损', status: 'error' },
};

const CHANNEL_SHORT: Record<CommerceChannel, string> = {
  tiktok_shop_br: 'TikTok Shop',
  mercadolivre: 'Mercado Livre',
  shopee_br: 'Shopee',
  amazon_br: 'Amazon',
  other: '其他',
};

// Opens on the concept whose price band rests on the most listings; board rank breaks ties.
function defaultConcept(bands: readonly CategoryPriceBand[], ranked: readonly string[]): string {
  const best = bands
    .filter(b => ranked.includes(b.conceptKey))
    .sort((a, b) => b.sampleCount - a.sampleCount || ranked.indexOf(a.conceptKey) - ranked.indexOf(b.conceptKey))[0];
  return best?.conceptKey ?? bands[0]?.conceptKey ?? 'overall';
}

// Channel presets take the upper end of each published range, the conservative side of a margin.
function channelFees(fee: BrazilPlatformFeeBenchmark) {
  return { platformFeePct: fee.commissionPctRange[1], platformFixedFeeBrl: fee.fixedPerItemFeeBrlRange?.[1] ?? 0 };
}

function crossBorderTiers(reference: BrazilReferenceSnapshot) {
  const current = reference.taxAndFees.remessaConformeCrossBorder.filter(t => t.referenceStatus === 'current_reference');
  return { small: current.find(t => t.tierKey === 'up_to_usd_50'), large: current.find(t => t.tierKey === 'above_usd_50') };
}

const trim = (v: number, digits: number) => fmtNumber(v, Number.isInteger(v) ? 0 : digits);
const range = (r: readonly [number, number] | null, unit: (v: number) => string) =>
  r === null ? '—' : r[0] === r[1] ? unit(r[0]) : `${unit(r[0])}–${unit(r[1])}`;

function NumberField({
  id,
  label,
  unit,
  value,
  max,
  step,
  origin,
  onChange,
}: {
  id: string;
  label: string;
  unit: string;
  value: number;
  max: number;
  step: number;
  origin?: Origin;
  onChange: (value: number) => void;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {origin ? <span className={`origin origin--${origin === '示例' ? 'example' : 'data'}`}>{origin}</span> : null}
      </label>
      <input
        className="field__range"
        type="range"
        min={0}
        max={Math.max(max, value)}
        step={step}
        value={value}
        aria-label={`${label}（${unit}）`}
        onChange={event => onChange(Number(event.target.value))}
      />
      <span className="field__input">
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min={0}
          step={step}
          value={Number.isFinite(value) ? value : ''}
          onChange={event => onChange(Math.max(0, Number(event.target.value) || 0))}
        />
        <span className="muted">{unit}</span>
      </span>
    </div>
  );
}

function CostStack({ price, result }: { price: number; result: UnitEconomicsResult }) {
  const s = result.stack;
  const parts = [
    { key: 'goods', label: '货值', value: s.goodsBrl, tone: 1 },
    { key: 'first', label: '头程', value: s.firstMileBrl, tone: 2 },
    { key: 'duty', label: '税费', value: s.dutyBrl, tone: 3 },
    { key: 'last', label: '尾程', value: s.lastMileBrl, tone: 4 },
    { key: 'fees', label: '佣金 + 平台费', value: s.feesBrl, tone: 5 },
    { key: 'returns', label: '退货损耗', value: s.returnsLossBrl, tone: 6 },
  ];
  const costs = parts.reduce((sum, p) => sum + p.value, 0);
  const scale = Math.max(price, costs) || 1;
  const profit = result.netProfitBrl;
  return (
    <div className="stack">
      <div className="stack__bar" role="img" aria-label={`售价 ${fmtBrl(price)} 拆解`}>
        {parts.map(p =>
          p.value > 0 ? <span key={p.key} className={`stack__seg tone-${p.tone}`} style={{ width: `${(p.value / scale) * 100}%` }} /> : null,
        )}
        {profit > 0 ? <span className="stack__seg stack__seg--profit" style={{ width: `${(profit / scale) * 100}%` }} /> : null}
        {profit < 0 ? <span className="stack__price" style={{ left: `${(price / scale) * 100}%` }} /> : null}
      </div>
      <table className="stack__table">
        <tbody>
          {parts.map(p => (
            <tr key={p.key}>
              <td>
                <i className={`swatch tone-${p.tone}`} />
                {p.label}
              </td>
              <td className="r num">{fmtBrl(p.value)}</td>
              <td className="r num muted">{fmtPct((p.value / (price || 1)) * 100, 1)}</td>
            </tr>
          ))}
          <tr className="stack__total">
            <td>
              <i className={`swatch ${profit >= 0 ? 'tone-profit' : 'tone-loss'}`} />
              {profit >= 0 ? '净利' : '亏损'}
            </td>
            <td className={`r num ${profit >= 0 ? 'up' : 'down'}`}>{fmtBrl(profit)}</td>
            <td className="r num muted">{fmtPct((profit / (price || 1)) * 100, 1)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export default function Simulator() {
  const [macro, catalog, factors, reference] = useSnapshots('macro', 'catalog', 'factors', 'reference');
  const { overlay } = useOverlay();
  const { params } = useLocation();
  const bands = catalog.categoryPriceBands;
  const fallback = useMemo(() => defaultConcept(bands, factors.opportunityBoard.map(e => e.conceptKey)), [bands, factors]);
  const conceptKey = bands.some(b => b.conceptKey === params.get('c')) ? params.get('c')! : fallback;
  const band = bands.find(b => b.conceptKey === conceptKey) ?? null;
  const fees = reference.taxAndFees.platformFees;
  const tiers = crossBorderTiers(reference);
  const smallParcelPct = tiers.small?.effectiveTotalPctRange?.[1] ?? 0;

  const initial = (): Assumptions => {
    const first = fees[0];
    return {
      ...EXAMPLES,
      dutyPct: smallParcelPct,
      platformFeePct: first ? channelFees(first).platformFeePct : 0,
      platformFixedFeeBrl: first ? channelFees(first).platformFixedFeeBrl : 0,
      sellingPriceBrl: band?.medianBrl ?? 50,
    };
  };
  const initialOrigin = (): Partial<Record<keyof Assumptions, Origin>> => ({
    usdCny: '示例',
    purchaseCostRmb: '示例',
    firstMileRmb: '示例',
    lastMileBrl: '示例',
    affiliateCommissionPct: '示例',
    returnRatePct: '示例',
    dutyPct: '参考',
    platformFeePct: '参考',
    platformFixedFeeBrl: '参考',
  });

  const [values, setValues] = useState<Assumptions>(initial);
  const [origin, setOrigin] = useState(initialOrigin);
  const [channel, setChannel] = useState<CommerceChannel | null>(fees[0]?.channel ?? null);
  const [uf, setUf] = useState('SP');

  useEffect(() => {
    if (band) setValues(v => ({ ...v, sellingPriceBrl: band.medianBrl }));
  }, [band]);

  const set = (key: keyof Assumptions, value: number) => {
    setValues(v => ({ ...v, [key]: value }));
    setOrigin(o => ({ ...o, [key]: undefined }));
    if (key === 'platformFeePct' || key === 'platformFixedFeeBrl') setChannel(null);
  };
  const applyChannel = (fee: BrazilPlatformFeeBenchmark) => {
    setValues(v => ({ ...v, ...channelFees(fee) }));
    setOrigin(o => ({ ...o, platformFeePct: '参考', platformFixedFeeBrl: '参考' }));
    setChannel(fee.channel);
  };

  const freight = reference.stateFreight.find(f => f.stateCode === uf) ?? null;
  const multiplier = freight?.relativeFreightMultiplier ?? 1;
  const usdBrl = macro.latest.usdBrl;
  const fx: FxBasis | null =
    macro.latest.cnyBrlEstimate !== null
      ? { kind: 'published', cnyBrl: macro.latest.cnyBrlEstimate }
      : usdBrl !== null
        ? { kind: 'derived', usdBrl, usdCny: values.usdCny }
        : null;
  const economics = (overrides: Partial<Assumptions> = {}) =>
    fx ? computeUnitEconomics({ ...values, ...overrides, lastMileBrl: (overrides.lastMileBrl ?? values.lastMileBrl) * multiplier, fx }) : null;
  const result = economics();
  const prefill = simulatorPrefill(conceptKey, overlay);
  const customsUsd = result && usdBrl ? (result.stack.goodsBrl + result.stack.firstMileBrl) / usdBrl : null;
  const overSmallParcel = customsUsd !== null && tiers.small?.maxCustomsValueUsd != null && customsUsd > tiers.small.maxCustomsValueUsd;

  const markers = result
    ? [
        { key: 'target', value: values.sellingPriceBrl, label: `售价 ${fmtBrl(values.sellingPriceBrl)}`, tone: 'ink' as const },
        ...(result.breakEvenPriceBrl !== null
          ? [{ key: 'be', value: result.breakEvenPriceBrl, label: `保本 ${fmtBrl(result.breakEvenPriceBrl)}`, tone: 'signal' as const }]
          : []),
      ]
    : [];
  const health = result ? HEALTH[result.health] : null;
  const channelRows = fees.map(fee => ({ fee, result: economics(channelFees(fee)) }));
  const maxChannelProfit = Math.max(...channelRows.map(r => Math.abs(r.result?.netProfitBrl ?? 0)), 0.01);

  return (
    <div className="wrap page sim">
      <PageHead title="定价沙盘">
        <span className="chip">PTAX {fmtShortDate(macro.latest.usdBrlDate)}</span>
        <span className="num">USD/BRL {fmtNumber(usdBrl, 4)}</span>
        <span className="num">CNY/BRL {fmtNumber(result?.cnyBrl ?? null, 4)}</span>
      </PageHead>

      <div className="grid sim__grid">
        <form className="panel span-5 sim__inputs" onSubmit={event => event.preventDefault()}>
          <div className="field-group">
            <h3>品类</h3>
            <label className="select">
              <span className="visually-hidden">品类</span>
              <select value={conceptKey} onChange={event => setParam('c', event.target.value, { replace: true })}>
                {bands.map(b => (
                  <option key={b.conceptKey} value={b.conceptKey}>
                    {b.labelZh} · n={b.sampleCount}
                  </option>
                ))}
              </select>
            </label>
            {band ? (
              <dl className="band-strip num">
                <div>
                  <dt>P25</dt>
                  <dd>{fmtBrl(band.p25Brl)}</dd>
                </div>
                <div>
                  <dt>中位</dt>
                  <dd>{fmtBrl(band.medianBrl)}</dd>
                </div>
                <div>
                  <dt>P75</dt>
                  <dd>{fmtBrl(band.p75Brl)}</dd>
                </div>
              </dl>
            ) : null}
          </div>

          <div className="field-group">
            <h3>渠道</h3>
            <div className="presets" role="radiogroup" aria-label="渠道费率">
              {fees.map(fee => (
                <button key={fee.channel} type="button" role="radio" aria-checked={channel === fee.channel} onClick={() => applyChannel(fee)}>
                  <b>{CHANNEL_SHORT[fee.channel]}</b>
                  <span className="num">
                    {range(fee.commissionPctRange, v => `${trim(v, 1)}%`)} · R$ {range(fee.fixedPerItemFeeBrlRange, v => trim(v, 2))}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="field-group">
            <h3>目的州</h3>
            <label className="select">
              <span className="visually-hidden">目的州</span>
              <select value={uf} onChange={event => setUf(event.target.value)}>
                {[...reference.stateFreight]
                  .sort((a, b) => a.relativeFreightMultiplier - b.relativeFreightMultiplier || a.stateCode.localeCompare(b.stateCode))
                  .map(f => (
                    <option key={f.stateCode} value={f.stateCode}>
                      {f.stateCode} · {f.stateName} · ×{fmtNumber(f.relativeFreightMultiplier, 2)}
                    </option>
                  ))}
              </select>
            </label>
            {freight ? (
              <dl className="band-strip num">
                <div>
                  <dt>运费系数</dt>
                  <dd>×{fmtNumber(multiplier, 2)}</dd>
                </div>
                <div>
                  <dt>尾程</dt>
                  <dd>{fmtBrl(values.lastMileBrl * multiplier)}</dd>
                </div>
                <div>
                  <dt>时效</dt>
                  <dd>
                    {freight.typicalTransitDaysMin}–{freight.typicalTransitDaysMax} 天
                  </dd>
                </div>
              </dl>
            ) : null}
          </div>

          <div className="field-group">
            <h3>进口税</h3>
            <div className="presets" role="radiogroup" aria-label="进口税预设">
              {tiers.small?.effectiveTotalPctRange ? (
                <button
                  type="button"
                  role="radio"
                  aria-checked={values.dutyPct === smallParcelPct}
                  onClick={() => {
                    setValues(v => ({ ...v, dutyPct: smallParcelPct }));
                    setOrigin(o => ({ ...o, dutyPct: '参考' }));
                  }}
                >
                  <b>Remessa ≤ US$50</b>
                  <span className="num">
                    II {tiers.small.importTaxPct}% · 合计 {range(tiers.small.effectiveTotalPctRange, v => `${trim(v, 1)}%`)}
                  </span>
                </button>
              ) : null}
              <button
                type="button"
                role="radio"
                aria-checked={values.dutyPct === 0}
                onClick={() => {
                  setValues(v => ({ ...v, dutyPct: 0 }));
                  setOrigin(o => ({ ...o, dutyPct: undefined }));
                }}
              >
                <b>本地仓 / 已含</b>
                <span className="num">0%</span>
              </button>
            </div>
            {customsUsd !== null ? (
              <dl className="band-strip num">
                <div>
                  <dt>申报货值</dt>
                  <dd className={overSmallParcel ? 'down' : ''}>US$ {fmtNumber(customsUsd, 2)}</dd>
                </div>
                {overSmallParcel && tiers.large ? (
                  <div>
                    <dt>超 US$50</dt>
                    <dd className="down">
                      II {tiers.large.importTaxPct}% − US${tiers.large.importTaxDeductionUsd ?? 0}
                    </dd>
                  </div>
                ) : null}
              </dl>
            ) : null}
          </div>

          {prefill ? (
            <div className="prefill">
              <span>
                私域 · <b>{prefill.source.tenantLabel}</b>
                {prefill.source.sellerSku ? <span className="mono muted"> {prefill.source.sellerSku}</span> : null}
              </span>
              <button
                type="button"
                className="btn btn--solid"
                onClick={() => {
                  setValues(v => ({
                    ...v,
                    purchaseCostRmb: prefill.purchaseCostRmb,
                    firstMileRmb: 0,
                    dutyPct: 0,
                    returnRatePct: prefill.returnRatePct,
                    affiliateCommissionPct: prefill.affiliateCommissionPct,
                    ...(prefill.platformFeePct !== null ? { platformFeePct: prefill.platformFeePct } : {}),
                  }));
                  setOrigin(o => ({
                    ...o,
                    purchaseCostRmb: '私域',
                    firstMileRmb: '私域',
                    dutyPct: '私域',
                    returnRatePct: '私域',
                    affiliateCommissionPct: '私域',
                    ...(prefill.platformFeePct !== null ? { platformFeePct: '私域' as const } : {}),
                  }));
                  if (prefill.platformFeePct !== null) setChannel(null);
                }}
              >
                填入实测
              </button>
            </div>
          ) : null}

          {fx?.kind === 'derived' ? (
            <div className="field-group">
              <NumberField id="usdCny" label="USD/CNY" unit="¥/US$" value={values.usdCny} max={8} step={0.01} origin={origin.usdCny} onChange={v => set('usdCny', v)} />
            </div>
          ) : null}

          {GROUPS.map(group => (
            <div key={group.title} className="field-group">
              <h3>{group.title}</h3>
              {group.fields.map(f => (
                <NumberField
                  key={f.key}
                  id={f.key}
                  label={f.label}
                  unit={f.unit}
                  value={values[f.key]}
                  max={f.max}
                  step={f.step}
                  origin={origin[f.key]}
                  onChange={v => set(f.key, v)}
                />
              ))}
            </div>
          ))}

          <div className="field-group field-group--price">
            <NumberField
              id="sellingPriceBrl"
              label="售价"
              unit="R$"
              value={values.sellingPriceBrl}
              max={Math.max(100, (band?.p75Brl ?? 50) * 3)}
              step={0.1}
              onChange={v => set('sellingPriceBrl', v)}
            />
          </div>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => {
              setValues(initial());
              setOrigin(initialOrigin());
              setChannel(fees[0]?.channel ?? null);
              setUf('SP');
            }}
          >
            重置
          </button>
        </form>

        <div className="span-7 sim__out">
          {result && health ? (
            <>
              <Panel
                title="每单结果"
                meta={
                  <span className={`status-tag status-tag--${health.status}`}>
                    <StatusIcon status={health.status} />
                    {health.label}
                  </span>
                }
              >
                <div className={`tiles tiles--3 verdict verdict--${result.health}`}>
                  <Tile label="净利 · 广告前" value={fmtBrl(result.netProfitBrl)} className={result.netProfitBrl >= 0 ? 'tile--up' : 'tile--down'} />
                  <Tile label="净利率" value={fmtPct(result.netMarginPct, 1)} />
                  <Tile label="保本 ROAS" value={result.breakEvenRoas === null ? '—' : fmtNumber(result.breakEvenRoas, 2)} />
                  <Tile label="最高 CPA" value={fmtBrl(result.maxCpaBrl)} />
                  <Tile label="保本售价" value={fmtBrl(result.breakEvenPriceBrl)} />
                  <Tile label="到岸成本" value={fmtBrl(result.landedCostBrl)} sub={<span className="num">毛利率 {fmtPct(result.grossMarginPct, 1)}</span>} />
                </div>
              </Panel>

              <Panel title={`${fmtBrl(values.sellingPriceBrl)} 拆解`} meta={<span className="num">实收 {fmtBrl(result.realizedRevenueBrl)}</span>}>
                <CostStack price={values.sellingPriceBrl} result={result} />
              </Panel>

              <Panel title="渠道对比" meta="费率取区间上限">
                <div className="table-scroll">
                  <table className="data-table channels">
                    <thead>
                      <tr>
                        <th>渠道</th>
                        <th className="r">佣金</th>
                        <th className="r">固定费</th>
                        <th className="r">净利</th>
                        <th className="channels__bar" aria-hidden="true" />
                        <th className="r">净利率</th>
                        <th className="r">保本 ROAS</th>
                      </tr>
                    </thead>
                    <tbody>
                      {channelRows.map(({ fee, result: r }) => (
                        <tr key={fee.channel} data-active={channel === fee.channel}>
                          <td>{CHANNEL_SHORT[fee.channel]}</td>
                          <td className="r num">{range(fee.commissionPctRange, v => `${trim(v, 1)}%`)}</td>
                          <td className="r num">{range(fee.fixedPerItemFeeBrlRange, v => trim(v, 2))}</td>
                          <td className={`r num ${(r?.netProfitBrl ?? 0) >= 0 ? 'up' : 'down'}`}>{fmtBrl(r?.netProfitBrl ?? null)}</td>
                          <td className="channels__bar">
                            <Bar value={Math.abs(r?.netProfitBrl ?? 0)} max={maxChannelProfit} tone={(r?.netProfitBrl ?? 0) >= 0 ? 'accent' : 'signal'} />
                          </td>
                          <td className="r num">{fmtPct(r?.netMarginPct ?? null, 1)}</td>
                          <td className="r num">{r?.breakEvenRoas == null ? '—' : fmtNumber(r.breakEvenRoas, 2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Panel>

              <Panel title="价格带位置" meta={band ? <span className="num">n={band.sampleCount}</span> : null}>
                {band ? (
                  <>
                    <BandChart rows={bandRows(band)} markers={markers} />
                    <ul className="position">
                      {bandRows(band).map(row => {
                        const pct = percentileInBand(row.band, values.sellingPriceBrl);
                        return (
                          <li key={row.key}>
                            <span>{row.label}</span>
                            <Bar value={pct} max={100} tone="ink" />
                            <span className="num">P{fmtNumber(pct, 0)}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                ) : (
                  <p className="muted">0 个标价样本</p>
                )}
              </Panel>
            </>
          ) : (
            <p className="failure">缺少 USD/BRL</p>
          )}
        </div>
      </div>
    </div>
  );
}
