import { Suspense, useState, type ReactNode } from 'react';
import { Link, navigate, ROUTES, useLocation } from '../app/router.tsx';
import { DataBoundary, useOverlay, useSnapshot, useSnapshots } from '../app/data.tsx';
import { fmtCompact, fmtNumber, fmtPct } from '../domain/format.ts';
import { PUBLIC_SCHEMA_VERSION, PRIVATE_OVERLAY_SCHEMA_VERSION } from '../data/contract.ts';
import { BrandMark, Delta, Spark, StatusIcon } from '../ui/primitives.tsx';
import { LensDrawer } from './LensDrawer.tsx';

function EditionPicker() {
  const manifest = useSnapshot('manifest');
  const { params, route } = useLocation();
  const latest = manifest.editionDate;
  const current = route?.key === 'pulse' ? params.get('ed') ?? latest : latest;
  const editions = manifest.editions.length ? manifest.editions : [{ date: latest, path: '', headline: '', opportunityCount: 0 }];
  return (
    <label className="edition-select" title={editions.length > 1 ? '切换历史版次' : '目前只有 1 期归档'}>
      <span className="visually-hidden">版次</span>
      <select
        value={current}
        disabled={editions.length < 2}
        onChange={event => navigate(event.target.value === latest ? '/' : `/?ed=${event.target.value}`)}
      >
        {editions.map(e => (
          <option key={e.date} value={e.date}>
            {e.date === latest ? `${e.date} · 最新` : e.date}
          </option>
        ))}
      </select>
    </label>
  );
}

function Ticker() {
  const [macro, health] = useSnapshots('macro', 'health');
  const m = macro.latest;
  const ok = health.statusCounts.ok;
  const total = health.connectors.length;
  const attention = total - ok;
  return (
    <div className="ticker">
      <div className="wrap ticker__row" aria-label="宏观与管线读数">
        <div className="tick">
          <span className="tick__label">USD/BRL</span>
          <span className="tick__value">{fmtNumber(m.usdBrl, 4)}</span>
          <Delta value={m.usdBrlDeltaPct} good="none" />
          <Spark values={macro.series.usdBrl.map(p => p.value)} width={64} height={18} />
        </div>
        <div className="tick">
          <span className="tick__label">CNY/BRL</span>
          <span className="tick__value">{fmtNumber(m.cnyBrlEstimate, 4)}</span>
        </div>
        <div className="tick">
          <span className="tick__label">30 日振幅</span>
          <span className="tick__value">{fmtPct(m.usdBrl30dVolatilityPct)}</span>
        </div>
        <div className="tick">
          <span className="tick__label">Selic</span>
          <span className="tick__value">{fmtPct(m.selicPct)}</span>
        </div>
        <div className="tick">
          <span className="tick__label">IPCA 月</span>
          <span className="tick__value">{fmtPct(m.ipcaMonthlyPct)}</span>
        </div>
        <div className="tick">
          <span className="tick__label">中国→巴西 {m.chinaImportPeriod ?? ''}</span>
          <span className="tick__value">US$ {fmtCompact(m.chinaImportTotalUsd)}</span>
          <Delta value={m.chinaImportMomPct} good="none" />
        </div>
        <Link className="tick" to="/pipeline">
          <StatusIcon status={attention > 0 ? 'partial' : 'ok'} />
          <span className="tick__label">来源</span>
          <span className="tick__value">
            {ok}/{total}
          </span>
        </Link>
      </div>
    </div>
  );
}

function LensButton({ onOpen }: { onOpen: () => void }) {
  const { overlay } = useOverlay();
  return (
    <button type="button" className="tool-btn" data-live={overlay !== null} onClick={onOpen} aria-haspopup="dialog">
      <span className="lamp" aria-hidden="true" />
      <span className="tool-btn__text">{overlay ? `私域：${overlay.tenantLabel}` : '私域透镜'}</span>
      <span className="visually-hidden">{overlay ? '' : '（未连接，公开模式）'}</span>
    </button>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const { route } = useLocation();
  const [lensOpen, setLensOpen] = useState(false);
  return (
    <>
      <a className="skip" href="#main">
        跳到正文
      </a>
      <header className="mast">
        <div className="wrap mast__row">
          <Link className="brand" to="/" aria-label="Rockmount 首页">
            <BrandMark />
            <span className="brand__name">ROCKMOUNT</span>
            <span className="brand__desk">巴西市场情报台</span>
          </Link>
          <nav className="nav" aria-label="主导航">
            {ROUTES.map(r => (
              <Link key={r.key} to={r.path} aria-current={route?.key === r.key ? 'page' : undefined}>
                {r.label}
              </Link>
            ))}
          </nav>
          <div className="mast__tools">
            <DataBoundary label="manifest">
              <Suspense fallback={null}>
                <EditionPicker />
              </Suspense>
            </DataBoundary>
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
          <a href="/data/manifest.json">公开数据 v{PUBLIC_SCHEMA_VERSION}</a>
          <span>私域契约 v{PRIVATE_OVERLAY_SCHEMA_VERSION}</span>
          <a href="/llms.txt">llms.txt</a>
          <span>公开脱敏快照 · 不构成投资或经营建议</span>
        </div>
      </footer>
      <LensDrawer open={lensOpen} onClose={() => setLensOpen(false)} />
    </>
  );
}
