import { Suspense, useMemo, useState, type ChangeEvent } from 'react';
import { useOverlay, useSnapshots } from '../app/data.tsx';
import { PRIVATE_OVERLAY_SCHEMA_VERSION, type PrivateLensId, type PrivateOverlayBundle } from '../data/contract.ts';
import { normalizeHandle, overlayCoverage } from '../data/merge.ts';
import { emptyOverlayTemplate, parsePrivateOverlay } from '../data/overlay.ts';
import { useI18n, type I18nKey } from '../i18n/index.tsx';
import { Boundary, CloseButton, Loading, Sheet } from '../ui/primitives.tsx';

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

export function LensDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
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
    <Sheet open={open} onClose={onClose} label={t('lens.button')} className="sheet--narrow">
      <header className="sheet__head">
        <h2>{t('lens.button')}</h2>
        <CloseButton onClick={onClose} />
      </header>
      <div className="sheet__scroll">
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
      </div>
    </Sheet>
  );
}
