import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useProvider } from '../../app/data.tsx';
import { setParam, useLocation } from '../../app/router.tsx';
import type { GeoStatesSnapshot } from '../../data/contract.ts';
import { formatCep, lookupCep, parseCep, type Cep, type CepLookupResult, type FetchJson } from '../../domain/cep.ts';
import { fmtCompact, fmtNumber } from '../../domain/format.ts';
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
  return (
    <ol className="trail" aria-label="查询路径">
      {result.attempts.map((a, i) => (
        <li key={i} data-outcome={a.outcome}>
          <StatusIcon status={a.outcome === 'ok' ? 'ok' : a.outcome === 'not_found' ? 'never_run' : 'error'} size={10} />
          {PROVIDER_LABEL[a.provider]} <span className="mono">{a.detail}</span>
        </li>
      ))}
    </ol>
  );
}

export function CepScout({ geo, onLocate }: { geo: GeoStatesSnapshot; onLocate: (uf: string) => void }) {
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

  return (
    <section className="scout" aria-label="CEP 查询">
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
            {phase.kind === 'loading' ? '查询中' : '查询'}
          </button>
        </form>
        <div className="scout__examples" aria-label="示例 CEP">
          {EXAMPLES.map(e => (
            <button key={e.cep} type="button" className="chip" onClick={() => void search(e.cep)} title={e.place}>
              {e.city}
            </button>
          ))}
        </div>
        <span className="scout__index num muted">{indexReady ? `索引 ${fmtNumber(geo.brazilTotals.municipalities)} 市镇` : ''}</span>
      </div>

      <div className="scout__result" aria-live="polite">
        {phase.kind === 'invalid' ? (
          <div className="scout__msg">
            <StatusIcon status="error" /> 需 8 位数字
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
                <dt>人均月收入</dt>
                <dd className="fig">R$ {fmtNumber(found.avgIncomeBrl)}</dd>
              </div>
              <div>
                <dt>较州均</dt>
                <dd className="fig">
                  {state && found.avgIncomeBrl !== null && state.avgIncomeBrl ? <Delta value={((found.avgIncomeBrl - state.avgIncomeBrl) / state.avgIncomeBrl) * 100} digits={0} /> : '—'}
                </dd>
              </div>
              <div>
                <dt>较全国</dt>
                <dd className="fig">
                  {found.avgIncomeBrl !== null && geo.brazilTotals.avgIncomeBrl ? (
                    <Delta value={((found.avgIncomeBrl - geo.brazilTotals.avgIncomeBrl) / geo.brazilTotals.avgIncomeBrl) * 100} digits={0} />
                  ) : (
                    '—'
                  )}
                </dd>
              </div>
              <div>
                <dt>人口</dt>
                <dd className="fig">{fmtCompact(found.population)}</dd>
              </div>
              <div>
                <dt>层级</dt>
                <dd>
                  <span className={`tier tier--${found.incomeTier ?? 'na'}`}>{found.incomeTier ?? '—'}</span>
                </dd>
              </div>
            </dl>
            {found.incomePercentile !== null ? (
              <div className="pctl" aria-label={`全国市镇收入分位 ${fmtNumber(found.incomePercentile, 1)}`}>
                <div className="pctl__track" aria-hidden="true">
                  <span style={{ left: `${found.incomePercentile}%` }} />
                </div>
                <div className="pctl__scale num">
                  <span>P0</span>
                  <b>P{fmtNumber(found.incomePercentile, 0)}</b>
                  <span>P100</span>
                </div>
              </div>
            ) : null}
            <Trail result={phase.result} />
          </article>
        ) : null}
        {phase.kind === 'done' && phase.result.kind === 'unmatched' ? (
          <div className="scout__msg">
            <StatusIcon status="partial" /> {phase.result.address.city} / {phase.result.address.uf} · 不在市镇索引
            <Trail result={phase.result} />
          </div>
        ) : null}
        {phase.kind === 'done' && phase.result.kind === 'not_found' ? (
          <div className="scout__msg">
            <StatusIcon status="never_run" /> <span className="mono">{formatCep(phase.cep)}</span> 无此 CEP
            <Trail result={phase.result} />
          </div>
        ) : null}
        {phase.kind === 'done' && phase.result.kind === 'unavailable' ? (
          <div className="scout__msg">
            <StatusIcon status="error" /> CEP 服务不可达
            <Trail result={phase.result} />
          </div>
        ) : null}
      </div>
    </section>
  );
}
