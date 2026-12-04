import { useMemo, useState, type ReactNode } from 'react';
import { useEdition, useSnapshot, useSnapshots } from '../app/data.tsx';
import { Link, useLocation } from '../app/router.tsx';
import type { BrazilRetailCalendarEntry, MacroLatestSnapshot, MacroSeriesPoint } from '../data/contract.ts';
import { fmtBrl, fmtDate, fmtNumber, fmtPct, fmtSaoPaulo, fmtShortDate } from '../domain/format.ts';
import { calendarTimelineWithLeadDays, dayOfYear, type CalendarMilestone } from '../domain/reference.ts';
import { useI18n, type I18nKey, type Locale, type SellerMode, type Translate } from '../i18n/index.tsx';
import { LineChart } from '../ui/LineChart.tsx';
import { Delta, PageHead, Panel, Spark, Tile, useWidth } from '../ui/primitives.tsx';

// ---------- FX & capital risk ----------

const VOLATILITY_ALERT_PCT = 6;
const DAY_MS = 86_400_000;

// The PTAX closes inside the 30 days ending at the latest one, the same window the exporter uses
// for `usdBrl30dVolatilityPct`.
function last30Days(series: readonly MacroSeriesPoint[]): MacroSeriesPoint[] {
  const latest = series.at(-1);
  if (!latest) return [];
  const end = Date.parse(`${latest.period}T00:00:00Z`);
  return series.filter(p => {
    const at = Date.parse(`${p.period}T00:00:00Z`);
    return Number.isFinite(at) && at >= end - 30 * DAY_MS && at <= end;
  });
}

function FxRisk({ latest: m, usdSeries, selic, ipca, sellerMode }: { latest: MacroLatestSnapshot; usdSeries: readonly MacroSeriesPoint[]; selic: readonly MacroSeriesPoint[]; ipca: readonly MacroSeriesPoint[]; sellerMode: SellerMode }) {
  const { locale, t } = useI18n();
  const window30 = useMemo(() => last30Days(usdSeries), [usdSeries]);
  const values = window30.map(p => p.value);
  const high = values.length ? Math.max(...values) : null;
  const low = values.length ? Math.min(...values) : null;
  const spreadPer1000 = high !== null && low !== null ? (high - low) * 1000 : null;
  const vol = m.usdBrl30dVolatilityPct;
  const crossborder = sellerMode === 'cn_crossborder';
  const alert = vol !== null && vol >= VOLATILITY_ALERT_PCT;

  return (
    <section className="section pulse-fx" aria-labelledby="pulse-fx-title">
      <header className="pulse-section__head">
        <h2 id="pulse-fx-title">{t('pulse.fx.title')}</h2>
        <span className="muted small">{t('pulse.fx.source', { date: fmtDate(m.usdBrlDate, locale) })}</span>
      </header>
      {alert ? (
        <div className={`sim-cliff ${vol >= VOLATILITY_ALERT_PCT * 1.5 ? 'sim-cliff--dead' : 'sim-cliff--near'}`} role="alert">
          <b className="sim-cliff__title">{t('pulse.fx.alertTitle')}</b>
          <p>{t('pulse.fx.alert', { pct: fmtPct(vol, 2, locale) })}</p>
        </div>
      ) : null}
      <div className={`tiles ${crossborder ? 'tiles--5' : 'tiles--4'}`}>
        <Tile
          label="USD/BRL"
          value={fmtNumber(m.usdBrl, 4, locale)}
          sub={
            <>
              <Delta value={m.usdBrlDeltaPct} good="none" /> <Spark values={values} width={84} height={20} />
            </>
          }
          foot={<>PTAX {m.usdBrlDate ? fmtDate(m.usdBrlDate, locale) : '—'}</>}
        />
        {crossborder ? (
          <Tile
            label="CNY/BRL"
            value={fmtNumber(m.cnyBrlEstimate, 4, locale)}
            sub={<span className="muted">¥10,000 = {fmtBrl((m.cnyBrlEstimate ?? 0) * 10000, 0, locale)}</span>}
          />
        ) : null}
        <Tile
          label={t('pulse.fx.vol')}
          value={<span className={alert ? 'geo-risk' : ''}>{fmtPct(vol, 2, locale)}</span>}
          sub={<span className="muted">{alert ? t('pulse.fx.volHigh', { pct: VOLATILITY_ALERT_PCT }) : t('pulse.fx.volCalm', { pct: VOLATILITY_ALERT_PCT })}</span>}
          foot={high !== null && low !== null ? `${fmtNumber(low, 4, locale)} – ${fmtNumber(high, 4, locale)}` : undefined}
        />
        {crossborder ? (
          <Tile label={t('pulse.fx.spread')} value={fmtBrl(spreadPer1000, 2, locale)} sub={<span className="muted">{t('pulse.fx.spreadSub')}</span>} />
        ) : null}
        <Tile
          label={t('pulse.fx.capital')}
          value={
            <>
              {fmtPct(m.selicPct, 2, locale)} <span className="tile__unit">{t('pulse.fx.perYear')}</span>
            </>
          }
          sub={
            <span className="muted">
              IPCA {fmtPct(m.ipcaMonthlyPct, 2, locale)} {t('pulse.fx.perMonth')}
              {ipca.length > 1 ? <Spark values={ipca.map(p => p.value)} width={64} height={18} kind="bars" /> : null}
            </span>
          }
          foot={selic.length > 1 ? <Spark values={selic.map(p => p.value)} width={96} height={18} /> : undefined}
        />
      </div>
      <Panel title={t('pulse.fx.chart')} meta={t('pulse.fx.chartMeta', { count: window30.length })}>
        <LineChart
          label={t('pulse.fx.chart')}
          points={window30.map(p => ({ label: fmtShortDate(p.period, locale), value: p.value }))}
          format={v => fmtNumber(v, 4, locale)}
          height={240}
        />
      </Panel>
    </section>
  );
}

// ---------- prep lead-time calendar ----------

type PresetKey = 'sea_80d' | 'air_15d' | 'local_7d';

const PREP_PRESETS: Record<PresetKey, { label: I18nKey; days: number; breakdown: I18nKey | null }> = {
  sea_80d: { label: 'pulse.prep.sea', days: 80, breakdown: 'pulse.prep.seaBreakdown' },
  air_15d: { label: 'pulse.prep.air', days: 15, breakdown: null },
  local_7d: { label: 'pulse.prep.local', days: 7, breakdown: null },
};

const PRESET_ORDER: readonly PresetKey[] = ['sea_80d', 'air_15d', 'local_7d'];
const DEFAULT_PRESET: Record<SellerMode, PresetKey> = { cn_crossborder: 'sea_80d', br_local: 'local_7d' };
const MIN_LEAD = 1;
const MAX_LEAD = 180;

const MONTH_START = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
const ROW_H = 22;

function milestoneLabel(m: CalendarMilestone, locale: Locale): string {
  return locale === 'pt-BR' ? m.entry.labelPt : m.label;
}

function monthLabel(index: number, locale: Locale): string {
  return locale === 'pt-BR'
    ? new Date(Date.UTC(2026, index, 1)).toLocaleString('pt-BR', { month: 'short', timeZone: 'UTC' }).replace('.', '')
    : `${index + 1}月`;
}

function NextPeak({ milestone: m, leadDays, t, locale }: { milestone: CalendarMilestone; leadDays: number; t: Translate; locale: Locale }) {
  const closed = m.daysToCutoff < 0;
  const label = milestoneLabel(m, locale);
  return (
    <div className={`peak ${closed ? 'peak--closed' : 'peak--open'}`} role="status">
      <div className="peak__main">
        <span className="peak__kicker">{t('pulse.prep.nextKicker', { days: leadDays })}</span>
        <p className="peak__headline">
          {closed ? t('pulse.prep.closed', { name: label, days: -m.daysToCutoff }) : t('pulse.prep.open', { name: label, days: m.daysToCutoff })}
        </p>
        {closed ? <p className="peak__advice">{t('pulse.prep.closedAdvice')}</p> : null}
      </div>
      <dl className="peak__dates">
        <div>
          <dt>{t('pulse.prep.peakDate')}</dt>
          <dd className="num">
            {fmtDate(m.targetDate, locale)} · {t('pulse.prep.inDays', { days: m.daysToDate })}
          </dd>
        </div>
        <div>
          <dt>{t('pulse.prep.cutoff')}</dt>
          <dd className={`num ${closed ? 'sim-neg' : ''}`}>{fmtDate(m.targetCutoffDate, locale)}</dd>
        </div>
      </dl>
    </div>
  );
}

function CalendarChart({ timeline, today, locale, t }: { timeline: readonly CalendarMilestone[]; today: string; locale: Locale; t: Translate }) {
  const [ref, width] = useWidth<HTMLDivElement>(420);
  const labelW = locale === 'pt-BR' ? 112 : 84;
  const plotW = Math.max(120, width - labelW - 44);
  const x = (day: number) => labelW + (Math.max(0, Math.min(365, day)) / 365) * plotW;
  const height = 20 + timeline.length * ROW_H + 4;
  const now = dayOfYear(today);
  return (
    <div className="cal" ref={ref}>
      <svg width={width} height={height} role="img" aria-label={t('pulse.prep.chartAria')}>
        {MONTH_START.map((d, i) => (
          <g key={i}>
            <line x1={x(d)} x2={x(d)} y1={14} y2={height} className="grid-line" />
            {plotW / 12 > 26 || i % 2 === 0 ? (
              <text x={x(d) + 2} y={10} className="axis-text">
                {monthLabel(i, locale)}
              </text>
            ) : null}
          </g>
        ))}
        {timeline.map((m, i) => {
          const cy = 20 + i * ROW_H + ROW_H / 2;
          const label = milestoneLabel(m, locale);
          return (
            <g key={m.entry.key} className={`cal__row cal__row--${m.phase}`}>
              <text x={0} y={cy + 4} className="cal__label">
                {label.length > 16 ? `${label.slice(0, 15)}…` : label}
              </text>
              <rect x={x(m.cutoffDay)} y={cy - 4} width={Math.max(2, x(m.day) - x(m.cutoffDay))} height={8} rx={2} className="cal__window" />
              <circle cx={x(m.day)} cy={cy} r={4.5} className="cal__dot" />
            </g>
          );
        })}
        <line x1={x(now)} x2={x(now)} y1={12} y2={height} className="cal__today" />
      </svg>
    </div>
  );
}

const PHASE_KEY: Record<CalendarMilestone['phase'], I18nKey> = {
  past: 'pulse.prep.phase.past',
  prep_closed: 'pulse.prep.phase.closed',
  prep_open: 'pulse.prep.phase.open',
};

function PrepCalendar({ entries, today, sellerMode }: { entries: readonly BrazilRetailCalendarEntry[]; today: string; sellerMode: SellerMode }) {
  const { locale, t } = useI18n();
  const [choice, setChoice] = useState<PresetKey | 'custom' | null>(null);
  const [customDays, setCustomDays] = useState(45);
  const active = choice ?? DEFAULT_PRESET[sellerMode];
  const leadDays = active === 'custom' ? customDays : PREP_PRESETS[active].days;
  const breakdown = active === 'custom' ? null : PREP_PRESETS[active].breakdown;

  const timeline = useMemo(() => calendarTimelineWithLeadDays(entries, today, leadDays), [entries, today, leadDays]);
  const upcoming = useMemo(() => [...timeline].filter(m => m.phase !== 'past').sort((a, b) => a.daysToDate - b.daysToDate), [timeline]);
  const next = upcoming[0];
  const list = useMemo(() => [...timeline].sort((a, b) => (a.phase === 'past' ? 1 : 0) - (b.phase === 'past' ? 1 : 0) || a.daysToDate - b.daysToDate), [timeline]);

  return (
    <section className="section pulse-prep" aria-labelledby="pulse-prep-title">
      <header className="pulse-section__head">
        <h2 id="pulse-prep-title">{t('pulse.prep.title')}</h2>
        <span className="muted small">{t('pulse.prep.today', { date: fmtDate(today, locale) })}</span>
      </header>
      <div className="prep-controls">
        <div className="sim-pills" role="radiogroup" aria-label={t('pulse.prep.presets')}>
          {PRESET_ORDER.map(key => (
            <button key={key} type="button" role="radio" aria-checked={active === key} onClick={() => setChoice(key)}>
              {t(PREP_PRESETS[key].label)}
            </button>
          ))}
          <button type="button" role="radio" aria-checked={active === 'custom'} onClick={() => setChoice('custom')}>
            {t('pulse.prep.custom')}
          </button>
        </div>
        {active === 'custom' ? (
          <span className="sim-field__input prep-controls__days">
            <label className="visually-hidden" htmlFor="prep-days">
              {t('pulse.prep.custom')}
            </label>
            <input
              id="prep-days"
              type="number"
              inputMode="numeric"
              min={MIN_LEAD}
              max={MAX_LEAD}
              step={1}
              value={customDays}
              onChange={event => {
                const next = Math.round(Number(event.target.value));
                setCustomDays(Number.isFinite(next) ? Math.max(MIN_LEAD, Math.min(MAX_LEAD, next)) : MIN_LEAD);
              }}
            />
            <span className="sim-field__unit">{t('pulse.prep.daysUnit')}</span>
          </span>
        ) : null}
        {breakdown ? <span className="chip">{t(breakdown)}</span> : null}
      </div>

      {next ? <NextPeak milestone={next} leadDays={leadDays} t={t} locale={locale} /> : null}

      <div className="grid">
        <Panel className="span-7" title={t('pulse.prep.chart')} meta={t('pulse.prep.chartMeta', { days: leadDays })}>
          <CalendarChart timeline={timeline} today={today} locale={locale} t={t} />
        </Panel>
        <Panel className="span-5" title={t('pulse.prep.list')}>
          <ol className="prep-list">
            {list.map(m => (
              <li key={m.entry.key} data-phase={m.phase}>
                <span className="prep-list__name">{milestoneLabel(m, locale)}</span>
                <span className="prep-list__date num">{fmtShortDate(m.targetDate, locale)}</span>
                <span className="prep-list__cutoff num">
                  {t('pulse.prep.cutoffShort')} {fmtShortDate(m.targetCutoffDate, locale)}
                </span>
                <span className={`prep-list__phase prep-list__phase--${m.phase}`}>
                  {m.phase === 'prep_open' ? t('pulse.prep.left', { days: m.daysToCutoff }) : t(PHASE_KEY[m.phase])}
                </span>
              </li>
            ))}
          </ol>
        </Panel>
      </div>
    </section>
  );
}

// ---------- latest edition ----------

function saoPauloToday(): string {
  return fmtSaoPaulo(Date.now()).slice(0, 10);
}

function LatestEdition({ notice }: { notice?: ReactNode }) {
  const [macro, reference] = useSnapshots('macro', 'reference');
  const { sellerMode, t } = useI18n();
  const today = useMemo(saoPauloToday, []);
  return (
    <div className="wrap page pulse">
      {notice}
      <PageHead title={t('nav.pulse')} />
      <FxRisk latest={macro.latest} usdSeries={macro.series.usdBrl} selic={macro.series.selic} ipca={macro.series.ipcaMonthly} sellerMode={sellerMode} />
      <PrepCalendar entries={reference.retailCalendar} today={today} sellerMode={sellerMode} />
    </div>
  );
}

// ---------- archived edition ----------

function ArchivedEdition({ date }: { date: string }) {
  const edition = useEdition(date);
  const { locale, sellerMode, t } = useI18n();
  const m = edition.macroLatest;
  const crossborder = sellerMode === 'cn_crossborder';
  return (
    <div className="wrap page pulse">
      <div className="archive-banner" role="status">
        <span>
          {t('pulse.archive.label')} <b className="mono">{fmtDate(edition.editionDate, locale)}</b>
        </span>
        <Link to="/pulse">{t('pulse.archive.latest')}</Link>
      </div>
      <PageHead title={t('nav.pulse')} />
      <div className={`tiles ${crossborder ? 'tiles--5' : 'tiles--4'}`}>
        <Tile label="USD/BRL" value={fmtNumber(m.usdBrl, 4, locale)} sub={<Delta value={m.usdBrlDeltaPct} good="none" />} />
        {crossborder ? <Tile label="CNY/BRL" value={fmtNumber(m.cnyBrlEstimate, 4, locale)} /> : null}
        <Tile label={t('pulse.fx.vol')} value={fmtPct(m.usdBrl30dVolatilityPct, 2, locale)} />
        <Tile label="Selic" value={fmtPct(m.selicPct, 2, locale)} />
        <Tile label="IPCA" value={fmtPct(m.ipcaMonthlyPct, 2, locale)} />
      </div>
    </div>
  );
}

export default function Pulse() {
  const { params } = useLocation();
  const manifest = useSnapshot('manifest');
  const { t } = useI18n();
  const requested = params.get('ed');
  if (!requested || requested === manifest.editionDate) return <LatestEdition />;
  // Only dates the manifest lists are fetched; a mistyped or expired link gets a plain answer, not a 404.
  if (!manifest.editions.some(e => e.date === requested)) {
    return (
      <LatestEdition
        notice={
          <div className="archive-banner" role="status">
            <span>{t('pulse.archive.missing', { date: requested })}</span>
            <Link to="/pulse">{t('pulse.archive.latest')}</Link>
          </div>
        }
      />
    );
  }
  return <ArchivedEdition date={requested} />;
}
