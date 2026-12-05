import { Suspense, useId, useMemo, useState, type ChangeEvent, type DragEvent } from 'react';
import { DataBoundary, useOverlay, useSnapshot, useSnapshots } from '../app/data.tsx';
import { useSimulatorState } from '../app/simulatorState.tsx';
import { PRIVATE_OVERLAY_SCHEMA_VERSION, type PrivateLensId, type PrivateOverlayBundle } from '../data/contract.ts';
import { normalizeHandle, overlayCoverage } from '../data/merge.ts';
import { emptyOverlayTemplate, parsePrivateOverlay } from '../data/overlay.ts';
import {
  DEFAULT_MONTHLY_UNITS,
  auditCsvBatch,
  describeAuditCliffLabel,
  exportAuditReportCsv,
  formatAuditDiagnosticShareText,
  generateCsvTemplate,
  type CsvAuditBatchResult,
  type CsvAuditRow,
  type CsvAuditStatus,
  type CsvField,
  type CsvRowErrorReason,
} from '../domain/csvAudit.ts';
import { fmtBrl, fmtPct } from '../domain/format.ts';
import { useI18n, type I18nKey } from '../i18n/index.tsx';
import { CHANNEL_NAME, channelFeeOptions, resolveCnyBrl, resolveFx } from '../pages/simulator/model.ts';
import { Boundary, CloseButton, Loading, Sheet, Tile } from '../ui/primitives.tsx';

export const LENSES: Record<PrivateLensId, { title: I18nKey; join: string; fields: I18nKey; where: I18nKey }> = {
  geo_profit: { title: 'lens.geo_profit.title', join: 'stateCode', fields: 'lens.geo_profit.fields', where: 'lens.geo_profit.where' },
  creator_credit: {
    title: 'lens.creator_credit.title',
    join: 'creatorKey · @handle',
    fields: 'lens.creator_credit.fields',
    where: 'lens.creator_credit.where',
  },
  sku_economics: {
    title: 'lens.sku_economics.title',
    join: 'conceptKey · productKey',
    fields: 'lens.sku_economics.fields',
    where: 'lens.sku_economics.where',
  },
  buyer_pain: { title: 'lens.buyer_pain.title', join: 'conceptKey', fields: 'lens.buyer_pain.fields', where: 'lens.buyer_pain.where' },
  ad_creative_economics: {
    title: 'lens.ad_creative_economics.title',
    join: 'videoKey',
    fields: 'lens.ad_creative_economics.fields',
    where: 'lens.ad_creative_economics.where',
  },
};

// Hands a string to the browser as a file. The Blob never leaves the tab.
function downloadText(fileName: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

// ---------- tab 1: local CSV batch audit ----------

interface AuditState {
  fileName: string;
  rawText: string;
}

const STATUS_KEY: Record<CsvAuditStatus, I18nKey> = {
  loss: 'csv.status.loss',
  cliff: 'csv.status.cliff',
  thin: 'csv.status.thin',
  healthy: 'csv.status.healthy',
};

const ERROR_KEY: Record<CsvRowErrorReason, I18nKey> = {
  invalid_price: 'csv.error.invalid_price',
  invalid_cost: 'csv.error.invalid_cost',
  invalid_channel: 'csv.error.invalid_channel',
  invalid_tax_kind: 'csv.error.invalid_tax_kind',
  invalid_origin_uf: 'csv.error.invalid_origin_uf',
  invalid_dest_uf: 'csv.error.invalid_dest_uf',
  remessa_channel_unsupported: 'csv.error.remessa_channel_unsupported',
  missing_fx: 'csv.error.missing_fx',
  missing_usd_brl: 'csv.error.missing_usd_brl',
  not_computable: 'csv.error.not_computable',
};

const CSV_FIELD_KEY: Record<CsvField, I18nKey> = {
  sku: 'csv.field.sku',
  cost: 'csv.field.cost',
  firstMile: 'csv.field.firstMile',
  sellingPriceBrl: 'csv.field.sellingPriceBrl',
  channel: 'csv.field.channel',
  originUf: 'csv.field.originUf',
  destUf: 'csv.field.destUf',
  lastMileBrl: 'csv.field.lastMileBrl',
  returnRatePct: 'csv.field.returnRatePct',
  taxKind: 'csv.field.taxKind',
  affiliateCommissionPct: 'csv.field.affiliateCommissionPct',
  acosPct: 'csv.field.acosPct',
  monthlyUnits: 'csv.field.monthlyUnits',
  fulfillment: 'csv.field.fulfillment',
  reverseShippingBrl: 'csv.field.reverseShippingBrl',
};

function RowNote({ row }: { row: CsvAuditRow }) {
  const { locale, t } = useI18n();
  const brl = (v: number) => fmtBrl(v, 2, locale);
  if (row.cliffAlert) {
    return <>{t('csv.note.cliff', { cliff: brl(row.cliffAlert.cliffPriceBrl), below: brl(row.cliffAlert.recommendedPriceBrl), escape: brl(row.cliffAlert.escapePriceBrl) })}</>;
  }
  if (row.status === 'loss') return <>{row.breakEvenPriceBrl === null ? t('csv.note.noBreakEven') : t('csv.note.breakEven', { price: brl(row.breakEvenPriceBrl) })}</>;
  if (row.status === 'thin') return <>{t('csv.note.thin')}</>;
  return <span className="muted">—</span>;
}

function AuditResult({
  audit,
  result,
  defaultMonthlyUnits,
  onDefaultMonthlyUnitsChange,
}: {
  audit: AuditState;
  result: CsvAuditBatchResult;
  defaultMonthlyUnits: number;
  onDefaultMonthlyUnitsChange: (value: number) => void;
}) {
  const { locale, t } = useI18n();
  const [onlyRisky, setOnlyRisky] = useState(false);
  const unitsInputId = useId();
  const unitsCaptionId = useId();
  const s = result.summary;
  const bleeding = fmtBrl(s.totalMonthlyBleedBrl, 2, locale);
  const rows = onlyRisky ? result.rows.filter(r => r.status === 'loss' || r.status === 'cliff') : result.rows;
  const errorsByReason = useMemo(() => {
    const map = new Map<CsvRowErrorReason, number[]>();
    for (const e of result.errors) map.set(e.reason, [...(map.get(e.reason) ?? []), e.line]);
    return [...map];
  }, [result]);

  return (
    <section className="csv-result" aria-label={t('csv.resultLabel', { file: audit.fileName })}>
      <div className="bleed-hero">
        <div className="bleed-hero__main">
          <span className="bleed-hero__kicker">{t('csv.hero.kicker')}</span>
          <strong className="bleed-hero__amount">
            <span>{bleeding}</span>
            <small>{t('csv.hero.perMonth')}</small>
          </strong>
          <p className="bleed-hero__summary">
            {t('csv.hero.summary', {
              total: s.totalRows,
              cliffLabel: describeAuditCliffLabel(result.rows, locale),
              cliff: s.cliffCount,
              lossThin: s.lossOrThinCount,
              bleed: bleeding,
            })}
          </p>
          <div className="bleed-hero__volume">
            <label htmlFor={unitsInputId}>{t('csv.hero.unitsLabel')}</label>
            <input
              id={unitsInputId}
              name="defaultMonthlyUnits"
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              value={defaultMonthlyUnits}
              aria-describedby={unitsCaptionId}
              onChange={event => onDefaultMonthlyUnitsChange(Math.max(0, Number(event.target.value) || 0))}
            />
            <span id={unitsCaptionId} className="muted small">
              {t(s.hasVolumeColumn ? 'csv.hero.unitsCaptionCsv' : 'csv.hero.unitsCaptionDefault')}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="btn btn--solid bleed-hero__cta"
          onClick={() => downloadText(t('csv.reportFile'), exportAuditReportCsv(result, locale), 'text/csv;charset=utf-8')}
        >
          {t('csv.export')}
        </button>
      </div>
      {s.mappedFields.length ? (
        <p className="csv-fields muted small">
          {t('csv.fieldsMapped')} {s.mappedFields.map(field => t(CSV_FIELD_KEY[field])).join(' · ')}
        </p>
      ) : null}
      <div className="tiles tiles--4 csv-kpis">
        <Tile label={t('csv.kpi.total')} value={s.totalRows} sub={<span className="muted small">{audit.fileName}</span>} />
        <Tile label={t('csv.kpi.loss')} value={<span className={s.lossCount ? 'sim-neg' : ''}>{s.lossCount}</span>} />
        <Tile label={t('csv.kpi.cliff')} value={<span className={s.cliffCount ? 'geo-risk' : ''}>{s.cliffCount}</span>} />
        <Tile
          label={t('csv.kpi.healthy')}
          value={<span className="sim-pos">{s.healthyCount}</span>}
          sub={s.thinCount ? <span className="muted small">{t('csv.kpi.thin', { count: s.thinCount })}</span> : undefined}
        />
      </div>
      {errorsByReason.length ? (
        <ul className="lens-errors" role="alert">
          {errorsByReason.map(([reason, lines]) => (
            <li key={reason}>{t(ERROR_KEY[reason], { lines: lines.join(', ') })}</li>
          ))}
        </ul>
      ) : null}
      <div className="csv-toolbar">
        <div className="sim-pills" role="radiogroup" aria-label={t('csv.filter')}>
          <button type="button" role="radio" aria-checked={!onlyRisky} onClick={() => setOnlyRisky(false)}>
            {t('csv.filter.all')}
          </button>
          <button type="button" role="radio" aria-checked={onlyRisky} onClick={() => setOnlyRisky(true)}>
            {t('csv.filter.risky')}
          </button>
        </div>
      </div>
      <div className="table-scroll csv-table-wrap" role="region" aria-label={t('csv.tableLabel')} tabIndex={0}>
        <table className="data-table csv-table">
          <thead>
            <tr>
              <th>SKU</th>
              <th>{t('in.channel')}</th>
              <th className="r">{t('csv.col.price')}</th>
              <th className="r">{t('csv.col.net')}</th>
              <th className="r">{t('csv.col.margin')}</th>
              <th>{t('csv.col.status')}</th>
              <th className="r">{t('csv.col.monthlyBleed')}</th>
              <th>{t('csv.col.note')}</th>
              <th className="r">{t('csv.col.safe')}</th>
              <th className="r">{t('csv.col.escape')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.line} data-status={row.status}>
                <td className="csv-table__sku">
                  <span className="mono">{row.sku || `#${row.line}`}</span>
                </td>
                <td>{CHANNEL_NAME[row.channel]}</td>
                <td className="r num">{fmtBrl(row.sellingPriceBrl, 2, locale)}</td>
                <td className={`r num ${row.netProfitBrl > 0 ? 'sim-pos' : 'sim-neg'}`}>{fmtBrl(row.netProfitBrl, 2, locale)}</td>
                <td className="r num">{fmtPct(row.netMarginPct, 1, locale)}</td>
                <td>
                  <span className={`csv-badge csv-badge--${row.status}`}>{t(STATUS_KEY[row.status])}</span>
                </td>
                <td className={`r num ${row.monthlyBleedBrl > 0 ? 'sim-neg' : ''}`}>{fmtBrl(row.monthlyBleedBrl, 2, locale)}</td>
                <td className="csv-table__note">
                  <RowNote row={row} />
                </td>
                <td className="r num">{fmtBrl(row.recommendedSafePriceBrl, 2, locale)}</td>
                <td className="r num">{fmtBrl(row.escapePriceBrl, 2, locale)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 ? <p className="muted small csv-empty">{t('csv.empty')}</p> : null}
      </div>
    </section>
  );
}

function AuditNextStep({ result, onSwitchToErp }: { result: CsvAuditBatchResult | null; onSwitchToErp: () => void }) {
  const { locale, t } = useI18n();
  const [copyFeedback, setCopyFeedback] = useState<'idle' | 'copied' | 'failed'>('idle');

  const copyShareText = async () => {
    if (!result) return;
    if (!navigator.clipboard) {
      setCopyFeedback('failed');
      return;
    }
    try {
      await navigator.clipboard.writeText(formatAuditDiagnosticShareText(result, locale));
      setCopyFeedback('copied');
      window.setTimeout(() => setCopyFeedback('idle'), 1600);
    } catch {
      setCopyFeedback('failed');
    }
  };

  const copyButton = (
    <button type="button" className={locale === 'pt-BR' ? 'btn btn--solid' : 'btn'} disabled={!result} onClick={() => void copyShareText()}>
      {t(locale === 'zh-CN' ? 'csv.next.cn.copy' : 'csv.next.br.copy')}
    </button>
  );
  const erpButton = (
    <button type="button" className={locale === 'zh-CN' ? 'btn btn--solid' : 'btn'} onClick={onSwitchToErp}>
      {t(locale === 'zh-CN' ? 'csv.next.cn.erp' : 'csv.next.br.erp')}
    </button>
  );

  return (
    <section className="csv-next">
      <div>
        <h3>{t(locale === 'zh-CN' ? 'csv.next.cn.title' : 'csv.next.br.title')}</h3>
        <p>{t(locale === 'zh-CN' ? 'csv.next.cn.body' : 'csv.next.br.body')}</p>
      </div>
      <div className="csv-next__actions">
        {locale === 'zh-CN' ? <>{erpButton}{copyButton}</> : <>{copyButton}{erpButton}</>}
        <span className="csv-copy-feedback" aria-live="polite">
          {copyFeedback === 'copied' ? t('csv.next.copied') : copyFeedback === 'failed' ? t('csv.next.copyFailed') : ''}
        </span>
      </div>
    </section>
  );
}

function CsvAudit({
  audit,
  onAudit,
  defaultMonthlyUnits,
  onDefaultMonthlyUnitsChange,
  onSwitchToErp,
}: {
  audit: AuditState | null;
  onAudit: (audit: AuditState | null) => void;
  defaultMonthlyUnits: number;
  onDefaultMonthlyUnitsChange: (value: number) => void;
  onSwitchToErp: () => void;
}) {
  const macro = useSnapshot('macro');
  const { locale, sellerMode, t } = useI18n();
  const fx = useMemo(() => resolveFx(macro.latest), [macro]);
  const { state: sim } = useSimulatorState(resolveCnyBrl(fx));
  const [dragging, setDragging] = useState(false);
  const [readError, setReadError] = useState(false);

  const result = useMemo(() => {
    if (!audit) return null;
    return auditCsvBatch(audit.rawText, {
      sellerMode,
      fx,
      usdBrl: macro.latest.usdBrl,
      defaultChannel: sim.channel,
      defaultTaxKind: sim.taxKind,
      defaultOriginUf: sim.originUf,
      defaultDestUf: sim.destUf,
      defaultLastMileBrl: sim.lastMileBrl,
      defaultSimplesRatePct: sim.simplesRatePct,
      defaultVetSpreadPct: sim.vetSpreadPct,
      defaultMonthlyUnits,
      defaultReverseShippingBrl: sim.reverseShippingCostBrl,
      defaultAffiliateCommissionPct: sim.affiliateCommissionPct,
      channelFeeOptions: channelFeeOptions(sim),
    });
  }, [audit, sellerMode, fx, macro.latest.usdBrl, sim, defaultMonthlyUnits]);

  const run = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      setReadError(false);
      onAudit({ fileName: file.name, rawText: text });
    } catch {
      setReadError(true);
      onAudit(null);
    }
  };

  const runSample = () => {
    setReadError(false);
    onAudit({ fileName: t('csv.templateFile'), rawText: generateCsvTemplate(locale) });
  };

  const onFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    void run(file);
  };

  const onDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(false);
    void run(event.dataTransfer.files[0]);
  };

  return (
    <div className="csv-audit">
      <p className="privacy" role="note">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 1 L14 3.5 V8 C14 11.5 11.3 14 8 15 C4.7 14 2 11.5 2 8 V3.5 Z" fill="currentColor" opacity="0.18" />
          <path d="M8 1 L14 3.5 V8 C14 11.5 11.3 14 8 15 C4.7 14 2 11.5 2 8 V3.5 Z M5.2 8.2 L7.2 10.1 L10.9 6.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
        <span>{t('csv.privacy')}</span>
      </p>
      <div className="csv-actions">
        <button type="button" className="btn btn--solid" onClick={runSample}>
          {t('csv.sample')}
        </button>
        <button type="button" className="btn" onClick={() => downloadText(t('csv.templateFile'), generateCsvTemplate(locale), 'text/csv;charset=utf-8')}>
          {t('csv.template')}
        </button>
        {audit ? (
          <button type="button" className="btn btn--ghost" onClick={() => { setReadError(false); onAudit(null); }}>
            {t('csv.clear')}
          </button>
        ) : null}
      </div>
      <label
        className="dropzone"
        data-dragging={dragging}
        onDragOver={event => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <input type="file" accept=".csv,text/csv" onChange={onFile} className="visually-hidden" />
        <b>{t('csv.drop')}</b>
        <span className="muted small">{t('csv.dropHint')}</span>
        <span className="muted small">
          {t('csv.defaults', { channel: CHANNEL_NAME[sim.channel], origin: sim.originUf, lastMile: fmtBrl(sim.lastMileBrl, 2, locale) })}
        </span>
      </label>
      {readError ? (
        <ul className="lens-errors" role="alert">
          <li>{t('csv.readError')}</li>
        </ul>
      ) : null}
      {audit && result ? (
        <AuditResult audit={audit} result={result} defaultMonthlyUnits={defaultMonthlyUnits} onDefaultMonthlyUnitsChange={onDefaultMonthlyUnitsChange} />
      ) : null}
      <AuditNextStep result={result} onSwitchToErp={onSwitchToErp} />
    </div>
  );
}

// ---------- tab 2: store / ERP connection + private overlay ----------

function Coverage({ overlay }: { overlay: PrivateOverlayBundle }) {
  const [geo, catalog, factors] = useSnapshots('geoStates', 'catalog', 'factors');
  const { t } = useI18n();
  const rows = useMemo(() => {
    const creators = Object.values(catalog.creators);
    return overlayCoverage(overlay, {
      stateCodes: new Set(geo.states.map(s => s.stateCode)),
      creatorKeys: new Set(creators.map(c => c.creatorKey)),
      creatorHandles: new Set(creators.map(c => normalizeHandle(c.creatorHandle)).filter((h): h is string => h !== undefined)),
      conceptKeys: new Set([...factors.opportunityBoard.map(e => e.conceptKey), ...catalog.categoryPriceBands.map(b => b.conceptKey)]),
      videoKeys: new Set(catalog.viralVideos.map(v => v.videoKey)),
    });
  }, [overlay, geo, catalog, factors]);
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>{t('lens.cov.lens')}</th>
          <th className="r">{t('lens.cov.rows')}</th>
          <th className="r">{t('lens.cov.joined')}</th>
          <th className="r">{t('lens.cov.rate')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(r => (
          <tr key={r.lens}>
            <td>{t(LENSES[r.lens].title)}</td>
            <td className="r num">{r.rows}</td>
            <td className="r num">{r.joined}</td>
            <td className="r num">{r.rows ? `${Math.round((r.joined / r.rows) * 100)}%` : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ErpConnect() {
  const { overlay, store, previewLocal, disconnect } = useOverlay();
  const [errors, setErrors] = useState<string[]>([]);
  const { t } = useI18n();

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    let json: unknown;
    try {
      json = JSON.parse(await file.text());
    } catch {
      setErrors([t('lens.invalidJson')]);
      return;
    }
    const result = parsePrivateOverlay(json);
    if (result.ok) {
      setErrors([]);
      previewLocal(result.bundle);
    } else {
      setErrors(result.errors);
    }
  };

  const templateHref = useMemo(
    () => `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(emptyOverlayTemplate('BR'), null, 2))}`,
    [],
  );

  return (
    <>
      <section className="erp-pitch">
        <h3>{t('erp.title')}</h3>
        <p>{t('erp.body')}</p>
        <ul>
          <li>{t('erp.point.margin')}</li>
          <li>{t('erp.point.restock')}</li>
          <li>{t('erp.point.geo')}</li>
        </ul>
        <p className="erp-pitch__sources mono small">Bling · Tiny · Mercado Livre · Shopee</p>
      </section>

      <div className={`lens-state ${overlay ? 'lens-state--live' : ''}`}>
        <span className="lamp" aria-hidden="true" />
        {overlay ? (
          <span>
            <b>{overlay.tenantLabel}</b> · {store === 'local_file' ? t('lens.store.local') : t('lens.store.tenant')}
          </span>
        ) : (
          <span>{t('lens.publicMode')}</span>
        )}
      </div>
      {overlay?.period || overlay?.fxAnchor ? (
        <dl className="band-strip num">
          {overlay.period ? (
            <div>
              <dt>{t('lens.period', { days: overlay.period.windowDays })}</dt>
              <dd>
                {overlay.period.startDate} → {overlay.period.endDate}
              </dd>
            </div>
          ) : null}
          {overlay.fxAnchor?.usdBrl != null ? (
            <div>
              <dt>{t('lens.anchor', { pair: 'USD/BRL' })}</dt>
              <dd>{overlay.fxAnchor.usdBrl.toFixed(4)}</dd>
            </div>
          ) : null}
          {overlay.fxAnchor?.cnyBrl != null ? (
            <div>
              <dt>{t('lens.anchor', { pair: 'CNY/BRL' })}</dt>
              <dd>{overlay.fxAnchor.cnyBrl.toFixed(4)}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      <ol className="lens-list">
        {(Object.keys(LENSES) as PrivateLensId[]).map(id => {
          const lens = LENSES[id];
          const live = overlay?.availableLenses.includes(id) ?? false;
          return (
            <li key={id} data-live={live}>
              <div className="lens-list__head">
                <b>{t(lens.title)}</b>
                <span className="lens-list__where">{t(lens.where)}</span>
                <span className={`lens-list__state ${live ? 'on' : ''}`}>{live ? t('lens.live') : t('lens.off')}</span>
              </div>
              <div className="lens-list__fields">{t(lens.fields)}</div>
              <div className="lens-list__meta mono">JOIN {lens.join}</div>
            </li>
          );
        })}
      </ol>

      <section className="lens-preview">
        <h3>
          {t('lens.preview')} <span className="mono muted">PrivateOverlayBundle v{PRIVATE_OVERLAY_SCHEMA_VERSION}</span>
        </h3>
        <div className="lens-actions">
          <label className="btn btn--solid">
            {t('lens.chooseJson')}
            <input type="file" accept="application/json,.json" onChange={onFile} className="visually-hidden" />
          </label>
          <a className="btn" href={templateHref} download="rockmount-private-overlay.template.json">
            {t('lens.template')}
          </a>
          {overlay && store === 'local_file' ? (
            <button type="button" className="btn btn--ghost" onClick={disconnect}>
              {t('lens.disconnect')}
            </button>
          ) : null}
        </div>
        <p className="lens-note muted small">{t('lens.note')}</p>
        {errors.length ? (
          <ul className="lens-errors" role="alert">
            {errors.map(e => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        ) : null}
        {overlay ? (
          <Boundary label="coverage">
            <Suspense fallback={<Loading rows={2} />}>
              <Coverage overlay={overlay} />
            </Suspense>
          </Boundary>
        ) : null}
      </section>
    </>
  );
}

// ---------- drawer ----------

type Tab = 'csv' | 'erp';

export function LensDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('csv');
  // Lives here, above the sheet body, so the audit survives closing the drawer and switching tabs.
  const [audit, setAudit] = useState<AuditState | null>(null);
  const [defaultMonthlyUnits, setDefaultMonthlyUnits] = useState(DEFAULT_MONTHLY_UNITS);
  const { t } = useI18n();
  const wide = tab === 'csv' && audit !== null;

  return (
    <Sheet open={open} onClose={onClose} label={t('lens.drawerTitle')} className={wide ? 'sheet--wide' : 'sheet--narrow'}>
      <header className="sheet__head">
        <h2>{t('lens.drawerTitle')}</h2>
        <CloseButton onClick={onClose} />
      </header>
      <div className="lens-tabs" role="tablist" aria-label={t('lens.drawerTitle')}>
        {(['csv', 'erp'] as const).map(key => (
          <button key={key} type="button" role="tab" id={`lens-tab-${key}`} aria-selected={tab === key} aria-controls="lens-panel" onClick={() => setTab(key)}>
            {t(key === 'csv' ? 'lens.tab.csv' : 'lens.tab.erp')}
          </button>
        ))}
      </div>
      <div className="sheet__scroll" role="tabpanel" id="lens-panel" aria-labelledby={`lens-tab-${tab}`}>
        {tab === 'csv' ? (
          <DataBoundary label="csv-audit">
            <Suspense fallback={<Loading rows={3} />}>
              <CsvAudit
                audit={audit}
                onAudit={setAudit}
                defaultMonthlyUnits={defaultMonthlyUnits}
                onDefaultMonthlyUnitsChange={setDefaultMonthlyUnits}
                onSwitchToErp={() => setTab('erp')}
              />
            </Suspense>
          </DataBoundary>
        ) : (
          <ErpConnect />
        )}
      </div>
    </Sheet>
  );
}
