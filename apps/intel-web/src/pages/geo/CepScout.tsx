import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useProvider } from '../../app/data.tsx';
import { setParam, useLocation } from '../../app/router.tsx';
import type { GeoStatesSnapshot } from '../../data/contract.ts';
import { formatCep, lookupCep, parseCep, type Cep, type CepLookupResult, type FetchJson } from '../../domain/cep.ts';
import { fmtBrl, fmtCompact, fmtNumber, fmtPct } from '../../domain/format.ts';
import type { GeoCepProfit } from '../../domain/geoProfit.ts';
import { useI18n } from '../../i18n/index.tsx';
import { Delta, StatusIcon } from '../../ui/primitives.tsx';

const EXAMPLES: ReadonlyArray<{ cep: string; city: string; place: string }> = [
  { cep: '01310-100', city: 'São Paulo', place: 'Av. Paulista' },
  { cep: '22041-001', city: 'Rio', place: 'Copacabana' },
  { cep: '40130-000', city: 'Salvador', place: 'Barra' },
  { cep: '70040-010', city: 'Brasília', place: 'Asa Norte' },
  { cep: '69005-010', city: 'Manaus', place: 'Centro' },
  { cep: '90010-000', city: 'Porto Alegre', place: 'Centro' },
];

const TIMEOUT_MS = 6000;

const browserFetchJson: FetchJson = async url => {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
};

type Phase =
  | { kind: 'idle' }
  | { kind: 'invalid' }
  | { kind: 'loading'; cep: Cep }
  | { kind: 'done'; cep: Cep; result: CepLookupResult };

function maskCep(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;
}

const PROVIDER_LABEL = { brasilapi: 'BrasilAPI', viacep: 'ViaCEP' } as const;

function Trail({ result }: { result: CepLookupResult }) {
  const { t } = useI18n();
  return (
    <ol className="trail" aria-label={t('cep.trail')}>
      {result.attempts.map((a, i) => (
        <li key={i} data-outcome={a.outcome}>
          <StatusIcon status={a.outcome === 'ok' ? 'ok' : a.outcome === 'not_found' ? 'never_run' : 'error'} size={10} />
          {PROVIDER_LABEL[a.provider]} <span className="mono">{a.detail}</span>
        </li>
      ))}
    </ol>
  );
}

function CepProfit({ profit }: { profit: GeoCepProfit }) {
  const { locale, t } = useI18n();
  const tone = profit.health === 'healthy' ? 'sim-pos' : profit.health === 'risk' ? 'geo-risk' : 'sim-neg';
  return (
    <dl className={`scout-card__profit scout-card__profit--${profit.health}`} aria-label={t('cep.profit.label', { origin: profit.originUf })}>
      <div>
        <dt>{t('cep.profit.net')}</dt>
        <dd className={`fig ${tone}`}>{fmtBrl(profit.netProfitBrl, 2, locale)}</dd>
        <dd className={`small num ${tone}`}>{fmtPct(profit.netMarginPct, 1, locale)}</dd>
      </div>
      <div>
        <dt>{t('cep.profit.freight', { origin: profit.originUf })}</dt>
        <dd className="fig">{fmtBrl(profit.estimatedFreightBrl, 2, locale)}</dd>
      </div>
      <div>
        <dt>{t('geo.transit')}</dt>
        <dd className="fig">{t('geo.days', { min: profit.transitDaysMin, max: profit.transitDaysMax })}</dd>
      </div>
      <div>
        <dt>DIFAL</dt>
        <dd className="fig">{fmtPct(profit.difalPct, 1, locale)}</dd>
        <dd className="small num muted">
          {profit.interstateIcmsPct === null ? t('geo.state.intrastate') : t('cep.profit.interstate', { pct: profit.interstateIcmsPct })}
        </dd>
      </div>
    </dl>
  );
}

export function CepScout({
  geo,
  onLocate,
  profitOf,
}: {
  geo: GeoStatesSnapshot;
  onLocate: (uf: string) => void;
  profitOf: (uf: string) => GeoCepProfit | null;
}) {
  const { locale, t } = useI18n();
  const provider = useProvider();
  const { params } = useLocation();
  const [input, setInput] = useState(() => maskCep(params.get('cep') ?? ''));
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [indexReady, setIndexReady] = useState(false);
  const run = useRef(0);

  const loadIndex = useCallback(() => {
    const pending = provider.loadPublicSnapshot('geoMunicipalities');
    void pending.then(() => setIndexReady(true), () => {});
    return pending;
  }, [provider]);

  const search = useCallback(
    async (raw: string) => {
      const cep = parseCep(raw);
      if (!cep) {
        setPhase({ kind: 'invalid' });
        return;
      }
      const id = ++run.current;
      setInput(formatCep(cep));
      setPhase({ kind: 'loading', cep });
      setParam('cep', cep, { replace: true });
      const result = await lookupCep(cep, browserFetchJson, loadIndex);
      if (id !== run.current) return;
      setPhase({ kind: 'done', cep, result });
      if (result.kind === 'found') onLocate(result.municipality.uf);
    },
    [loadIndex, onLocate],
  );

  useEffect(() => {
    const initial = params.get('cep');
    if (initial && parseCep(initial)) void search(initial);
  }, []); // once, for a shared ?cep= link

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void search(input);
  };

  const found = phase.kind === 'done' && phase.result.kind === 'found' ? phase.result.municipality : null;
  const state = found ? geo.states.find(s => s.stateCode === found.uf) : undefined;
  const profit = found ? profitOf(found.uf) : null;

  return (
    <section className="scout" aria-label={t('cep.label')}>
      <div className="scout__bar">
        <form className="scout__form" onSubmit={onSubmit}>
          <label className="scout__label" htmlFor="cep-input">
            CEP
          </label>
          <input
            id="cep-input"
            className="scout__input mono"
            inputMode="numeric"
            autoComplete="postal-code"
            placeholder="00000-000"
            value={input}
            onFocus={() => void loadIndex()}
            onChange={event => setInput(maskCep(event.target.value))}
            aria-invalid={phase.kind === 'invalid'}
          />
          <button type="submit" className="btn btn--solid" disabled={phase.kind === 'loading'}>
            {phase.kind === 'loading' ? t('cep.searching') : t('cep.search')}
          </button>
        </form>
        <div className="scout__examples" aria-label={t('cep.examples')}>
          {EXAMPLES.map(e => (
            <button key={e.cep} type="button" className="chip" onClick={() => void search(e.cep)} title={e.place}>
              {e.city}
            </button>
          ))}
        </div>
        <span className="scout__index num muted">{indexReady ? t('cep.index', { count: fmtNumber(geo.brazilTotals.municipalities, 0, locale) }) : ''}</span>
      </div>

      <div className="scout__result" aria-live="polite">
        {phase.kind === 'invalid' ? (
          <div className="scout__msg">
            <StatusIcon status="error" /> {t('cep.invalid')}
          </div>
        ) : null}
        {phase.kind === 'loading' ? (
          <div className="scout__msg">
            <span className="scout__pulse" aria-hidden="true" /> <span className="mono">{formatCep(phase.cep)}</span>
          </div>
        ) : null}
        {found && phase.kind === 'done' && phase.result.kind === 'found' ? (
          <article className="scout-card">
            <div className="scout-card__who">
              <span className="mono muted">{formatCep(phase.cep)}</span>
              <b>
                {found.name} <span className="mono">{found.uf}</span>
              </b>
              <span className="muted">{[phase.result.address.street, phase.result.address.neighborhood].filter(Boolean).join(' · ')}</span>
            </div>
            <dl className="scout-card__stats">
              <div>
                <dt>{t('geo.metric.income')}</dt>
                <dd className="fig">{fmtBrl(found.avgIncomeBrl, 0, locale)}</dd>
              </div>
              <div>
                <dt>{t('cep.vsState')}</dt>
                <dd className="fig">
                  {state && found.avgIncomeBrl !== null && state.avgIncomeBrl ? <Delta value={((found.avgIncomeBrl - state.avgIncomeBrl) / state.avgIncomeBrl) * 100} digits={0} /> : '—'}
                </dd>
              </div>
              <div>
                <dt>{t('cep.vsNational')}</dt>
                <dd className="fig">
                  {found.avgIncomeBrl !== null && geo.brazilTotals.avgIncomeBrl ? (
                    <Delta value={((found.avgIncomeBrl - geo.brazilTotals.avgIncomeBrl) / geo.brazilTotals.avgIncomeBrl) * 100} digits={0} />
                  ) : (
                    '—'
                  )}
                </dd>
              </div>
              <div>
                <dt>{t('geo.metric.population')}</dt>
                <dd className="fig">{fmtCompact(found.population, locale)}</dd>
              </div>
              <div>
                <dt>{t('geo.state.tier')}</dt>
                <dd>
                  <span className={`tier tier--${found.incomeTier ?? 'na'}`}>{found.incomeTier ?? '—'}</span>
                </dd>
              </div>
            </dl>
            {found.incomePercentile !== null ? (
              <div className="pctl" aria-label={t('cep.percentile', { pct: fmtNumber(found.incomePercentile, 1, locale) })}>
                <div className="pctl__track" aria-hidden="true">
                  <span style={{ left: `${found.incomePercentile}%` }} />
                </div>
                <div className="pctl__scale num">
                  <span>P0</span>
                  <b>P{fmtNumber(found.incomePercentile, 0, locale)}</b>
                  <span>P100</span>
                </div>
              </div>
            ) : null}
            {profit ? <CepProfit profit={profit} /> : null}
            <Trail result={phase.result} />
          </article>
        ) : null}
        {phase.kind === 'done' && phase.result.kind === 'unmatched' ? (
          <div className="scout__msg">
            <StatusIcon status="partial" /> {phase.result.address.city} / {phase.result.address.uf} · {t('cep.unmatched')}
            <Trail result={phase.result} />
          </div>
        ) : null}
        {phase.kind === 'done' && phase.result.kind === 'not_found' ? (
          <div className="scout__msg">
            <StatusIcon status="never_run" /> <span className="mono">{formatCep(phase.cep)}</span> {t('cep.notFound')}
            <Trail result={phase.result} />
          </div>
        ) : null}
        {phase.kind === 'done' && phase.result.kind === 'unavailable' ? (
          <div className="scout__msg">
            <StatusIcon status="error" /> {t('cep.unavailable')}
            <Trail result={phase.result} />
          </div>
        ) : null}
      </div>
    </section>
  );
}
