import { Suspense, useMemo, useState, type ChangeEvent } from 'react';
import { useOverlay, useSnapshots } from '../app/data.tsx';
import { PRIVATE_OVERLAY_SCHEMA_VERSION, type PrivateLensId, type PrivateOverlayBundle } from '../data/contract.ts';
import { normalizeHandle, overlayCoverage } from '../data/merge.ts';
import { emptyOverlayTemplate, parsePrivateOverlay } from '../data/overlay.ts';
import { Boundary, CloseButton, Loading, Sheet } from '../ui/primitives.tsx';

export const LENSES: Record<PrivateLensId, { title: string; join: string; fields: string; where: string }> = {
  geo_profit: {
    title: '地域盈利',
    join: 'stateCode',
    fields: '订单 · GMV · 净利率 · 退货率 · 运费 · ROAS · 妥投率 · 时效',
    where: '消费力地图',
  },
  creator_credit: {
    title: '达人信用',
    join: 'creatorKey · @handle',
    fields: '寄样 · 出片 · 履约率 · 回复时长 · 净 ROAS · 信用层',
    where: '机会雷达 · 达人',
  },
  sku_economics: {
    title: 'SKU 经济',
    join: 'conceptKey · productKey',
    fields: '到岸成本 · 销量 · GMV · 净利率 · 付费 ROAS · 库存天',
    where: '品类档案 · 定价沙盘',
  },
  buyer_pain: {
    title: '买家痛点',
    join: 'conceptKey',
    fields: '异议占比 · 退货原因',
    where: '品类档案',
  },
  ad_creative_economics: {
    title: '素材经济',
    join: 'videoKey',
    fields: '消耗 · ROAS · CTR · 疲劳度',
    where: '机会雷达 · 起量视频',
  },
};

function Coverage({ overlay }: { overlay: PrivateOverlayBundle }) {
  const [geo, catalog, factors] = useSnapshots('geoStates', 'catalog', 'factors');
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
          <th>透镜</th>
          <th className="r">行</th>
          <th className="r">命中</th>
          <th className="r">命中率</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(r => (
          <tr key={r.lens}>
            <td>{LENSES[r.lens].title}</td>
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

  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    let json: unknown;
    try {
      json = JSON.parse(await file.text());
    } catch {
      setErrors(['不是合法的 JSON 文件']);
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
    <Sheet open={open} onClose={onClose} label="私域透镜" className="sheet--narrow">
      <header className="sheet__head">
        <h2>私域透镜</h2>
        <CloseButton onClick={onClose} />
      </header>
      <div className="sheet__scroll">
        <div className={`lens-state ${overlay ? 'lens-state--live' : ''}`}>
          <span className="lamp" aria-hidden="true" />
          {overlay ? (
            <span>
              <b>{overlay.tenantLabel}</b> · {store === 'local_file' ? '本机文件' : '租户接口'}
            </span>
          ) : (
            <span>公开模式</span>
          )}
        </div>
        {overlay?.period || overlay?.fxAnchor ? (
          <dl className="band-strip num">
            {overlay.period ? (
              <div>
                <dt>周期 · {overlay.period.windowDays} 天</dt>
                <dd>
                  {overlay.period.startDate} → {overlay.period.endDate}
                </dd>
              </div>
            ) : null}
            {overlay.fxAnchor?.usdBrl != null ? (
              <div>
                <dt>USD/BRL 锚</dt>
                <dd>{overlay.fxAnchor.usdBrl.toFixed(4)}</dd>
              </div>
            ) : null}
            {overlay.fxAnchor?.cnyBrl != null ? (
              <div>
                <dt>CNY/BRL 锚</dt>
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
                  <b>{lens.title}</b>
                  <span className="lens-list__where">{lens.where}</span>
                  <span className={`lens-list__state ${live ? 'on' : ''}`}>{live ? '已叠加' : '未连接'}</span>
                </div>
                <div className="lens-list__fields">{lens.fields}</div>
                <div className="lens-list__meta mono">JOIN {lens.join}</div>
              </li>
            );
          })}
        </ol>

        <section className="lens-preview">
          <h3>
            本机预览 <span className="mono muted">PrivateOverlayBundle v{PRIVATE_OVERLAY_SCHEMA_VERSION}</span>
          </h3>
          <div className="lens-actions">
            <label className="btn btn--solid">
              选择 JSON
              <input type="file" accept="application/json,.json" onChange={onFile} className="visually-hidden" />
            </label>
            <a className="btn" href={templateHref} download="rockmount-private-overlay.template.json">
              空白模板
            </a>
            {overlay && store === 'local_file' ? (
              <button type="button" className="btn btn--ghost" onClick={disconnect}>
                断开
              </button>
            ) : null}
          </div>
          <p className="lens-note muted small">仅在本标签页内存解析，不上传，刷新即清除。</p>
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
