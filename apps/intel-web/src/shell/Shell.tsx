import { Suspense, useState, type ReactNode } from 'react';
import { Link, NAV_ROUTES, useLocation } from '../app/router.tsx';
import { DataBoundary, useOverlay, useSnapshots } from '../app/data.tsx';
import { fmtCompact, fmtNumber, fmtPct } from '../domain/format.ts';
import { useI18n, type Locale } from '../i18n/index.tsx';
import { BrandMark, Delta, Spark } from '../ui/primitives.tsx';
import { LensDrawer } from './LensDrawer.tsx';

function Ticker() {
  const [macro] = useSnapshots('macro');
  const { locale, sellerMode, t } = useI18n();
  const m = macro.latest;
  return (
    <div className="ticker">
      <div className="wrap ticker__row" aria-label={t('ticker.label')}>
        <div className="tick">
          <span className="tick__label">USD/BRL</span>
          <span className="tick__value">{fmtNumber(m.usdBrl, 4, locale)}</span>
          <Delta value={m.usdBrlDeltaPct} good="none" />
          <Spark values={macro.series.usdBrl.map(p => p.value)} width={64} height={18} />
        </div>
        {sellerMode === 'cn_crossborder' ? (
          <div className="tick">
            <span className="tick__label">CNY/BRL</span>
            <span className="tick__value">{fmtNumber(m.cnyBrlEstimate, 4, locale)}</span>
          </div>
        ) : null}
        <div className="tick">
          <span className="tick__label">{t('ticker.vol30d')}</span>
          <span className="tick__value">{fmtPct(m.usdBrl30dVolatilityPct, 2, locale)}</span>
        </div>
        <div className="tick">
          <span className="tick__label">Selic</span>
          <span className="tick__value">{fmtPct(m.selicPct, 2, locale)}</span>
        </div>
        <div className="tick">
          <span className="tick__label">{t('ticker.ipca')}</span>
          <span className="tick__value">{fmtPct(m.ipcaMonthlyPct, 2, locale)}</span>
        </div>
        {sellerMode === 'cn_crossborder' ? (
          <div className="tick">
            <span className="tick__label">
              {t('ticker.chinaImports')} {m.chinaImportPeriod ?? ''}
            </span>
            <span className="tick__value">US$ {fmtCompact(m.chinaImportTotalUsd)}</span>
            <Delta value={m.chinaImportMomPct} good="none" />
          </div>
        ) : null}
      </div>
    </div>
  );
}

// Each option names itself in its own language, so a reader can always find the way back.
const LOCALE_OPTIONS: ReadonlyArray<{ locale: Locale; full: string; short: string }> = [
  { locale: 'zh-CN', full: '🇨🇳 中文出海', short: '🇨🇳 中文' },
  { locale: 'pt-BR', full: '🇧🇷 Português (BR)', short: '🇧🇷 PT' },
];

function LocaleSwitch() {
  const { locale, setLocale, t } = useI18n();
  return (
    <div className="locale-switch" role="radiogroup" aria-label={t('locale.label')}>
      {LOCALE_OPTIONS.map(o => (
        <button
          key={o.locale}
          type="button"
          role="radio"
          lang={o.locale}
          aria-checked={locale === o.locale}
          aria-label={o.full}
          onClick={() => setLocale(o.locale)}
        >
          <span className="locale-switch__full" aria-hidden="true">
            {o.full}
          </span>
          <span className="locale-switch__short" aria-hidden="true">
            {o.short}
          </span>
        </button>
      ))}
    </div>
  );
}

function LensButton({ onOpen }: { onOpen: () => void }) {
  const { overlay } = useOverlay();
  const { t } = useI18n();
  return (
    <button type="button" className="tool-btn" data-live={overlay !== null} onClick={onOpen} aria-haspopup="dialog">
      <span className="lamp" aria-hidden="true" />
      <span className="tool-btn__text">{overlay ? t('lens.buttonLive', { tenant: overlay.tenantLabel }) : t('lens.button')}</span>
    </button>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { route } = useLocation();
  const { t } = useI18n();
  const [lensOpen, setLensOpen] = useState(false);
  return (
    <>
      <a className="skip" href="#main">
        {t('shell.skip')}
      </a>
      <header className="mast">
        <div className="wrap mast__row">
          <Link className="brand" to="/" aria-label={t('shell.home')}>
            <BrandMark />
            <span className="brand__name">ROCKMOUNT</span>
            <span className="brand__desk">{t('brand.subtitle')}</span>
          </Link>
          <nav className="nav" aria-label={t('shell.nav')}>
            {NAV_ROUTES.map(r => (
              <Link key={r.key} to={r.path} aria-current={route?.key === r.key ? 'page' : undefined}>
                {t(r.label)}
              </Link>
            ))}
          </nav>
          <div className="mast__tools">
            <LocaleSwitch />
            <LensButton onOpen={() => setLensOpen(true)} />
          </div>
        </div>
        {route?.key === 'pulse' ? null : (
          <DataBoundary label="ticker">
            <Suspense fallback={<div className="ticker ticker--empty" />}>
              <Ticker />
            </Suspense>
          </DataBoundary>
        )}
      </header>
      <main id="main">{children}</main>
      <footer className="foot">
        <div className="wrap foot__row">
          <span className="brand__name">ROCKMOUNT</span>
          <span>{t('footer.disclaimer')}</span>
        </div>
      </footer>
      <LensDrawer open={lensOpen} onClose={() => setLensOpen(false)} />
    </>
  );
}
