import { Fragment } from 'react';
import { useSnapshots } from '../app/data.tsx';
import { Link } from '../app/router.tsx';
import type { ConnectorHealthStatus } from '../data/contract.ts';
import { fmtBytes, fmtCompact, fmtDate, fmtNumber, fmtSaoPaulo } from '../domain/format.ts';
import { Bar, PageHead, Panel, STATUS_META, StatusIcon, StatusTag, Tile } from '../ui/primitives.tsx';

const TIERS: Record<string, string> = {
  official_api: '官方接口',
  public_web: '公开电商与搜索',
  ad_library: '广告库',
  sentiment: '消费者舆情',
};

const TABLE_LABELS: Record<string, string> = {
  geo_regions: '地理区划',
  geo_cep_cache: 'CEP 缓存',
  macro_series: '宏观序列点',
  market_items: '商品条目',
  market_signals: '市场信号',
  fetch_runs: '采集运行',
  entity_aliases: '实体别名',
  market_factors: '因子值',
};

export default function Pipeline() {
  const [health, manifest] = useSnapshots('health', 'manifest');
  const statuses = (Object.keys(STATUS_META) as ConnectorHealthStatus[])
    .filter(s => health.statusCounts[s] > 0)
    .sort((a, b) => STATUS_META[a].rank - STATUS_META[b].rank);
  const tiers = [...new Set(health.connectors.map(c => c.tier))];
  const files = Object.entries(manifest.files).sort(([a], [b]) => a.localeCompare(b));
  const counts = Object.entries(health.tableCounts).sort(([, a], [, b]) => b - a);
  const maxCount = Math.max(...counts.map(([, n]) => n), 1);
  const totalRows = counts.reduce((s, [, n]) => s + n, 0);
  const totalBytes = files.reduce((s, [, f]) => s + f.bytes, 0);
  const fetched = health.connectors.reduce((s, c) => s + c.itemsFetched, 0);
  const upserted = health.connectors.reduce((s, c) => s + c.itemsUpserted, 0);

  return (
    <div className="wrap page pipeline">
      <PageHead title="数据心跳">
        <span className="num">{fmtDate(health.editionDate)}</span>
        <span className="chip">
          <StatusIcon status={health.statusCounts.ok === health.connectors.length ? 'ok' : 'partial'} />
          <span className="num">
            {health.statusCounts.ok}/{health.connectors.length} 正常
          </span>
        </span>
      </PageHead>

      <div className="tiles tiles--6">
        <Tile label="连接器" value={health.connectors.length} sub={<span className="num">{tiers.length} 类来源</span>} />
        {statuses.slice(0, 3).map(s => (
          <Tile
            key={s}
            label={
              <>
                <StatusIcon status={s} /> {STATUS_META[s].label}
              </>
            }
            value={health.statusCounts[s]}
          />
        ))}
        <Tile label="本期抓取 / 入库" value={fmtCompact(fetched)} sub={<span className="num">入库 {fmtCompact(upserted)}</span>} />
        <Tile label="快照文件" value={files.length + 1} sub={<span className="num">{fmtBytes(totalBytes)}</span>} />
      </div>

      <div className="health-strip" role="img" aria-label={statuses.map(s => `${STATUS_META[s].label} ${health.statusCounts[s]}`).join('，')}>
        {[...health.connectors]
          .sort((a, b) => STATUS_META[a.status].rank - STATUS_META[b.status].rank)
          .map(c => (
            <span key={c.source} className={`health-strip__cell status-bg--${c.status}`} title={`${c.labelZh} · ${STATUS_META[c.status].label}`} />
          ))}
      </div>

      <Panel title="连接器" meta="时间为圣保罗">
        <div className="table-scroll">
          <table className="data-table connectors">
            <thead>
              <tr>
                <th>连接器</th>
                <th>状态</th>
                <th className="r">HTTP</th>
                <th className="r">抓取</th>
                <th className="r">入库</th>
                <th className="nowrap">最近快照</th>
                <th className="nowrap">最近启动</th>
                <th>原因</th>
              </tr>
            </thead>
            <tbody>
              {tiers.map(tier => (
                <Fragment key={tier}>
                  <tr className="group-row">
                    <th colSpan={8} scope="colgroup">
                      {TIERS[tier] ?? tier} <span className="num muted">{health.connectors.filter(c => c.tier === tier).length}</span>
                    </th>
                  </tr>
                  {health.connectors
                    .filter(c => c.tier === tier)
                    .map(c => (
                      <tr key={c.source} data-status={c.status}>
                        <td>
                          <b>{c.labelZh}</b>
                          <span className="muted small connectors__en">{c.label}</span>
                        </td>
                        <td className="nowrap">
                          <StatusTag status={c.status} />
                        </td>
                        <td className="r num">{c.httpStatus ?? '—'}</td>
                        <td className="r num">{fmtNumber(c.itemsFetched)}</td>
                        <td className="r num">{fmtNumber(c.itemsUpserted)}</td>
                        <td className="num nowrap">{c.lastSnapshotDate ?? '—'}</td>
                        <td className="num nowrap">{fmtSaoPaulo(c.lastStartedAt)}</td>
                        <td>{c.reason ? <code className="reason">{c.reason}</code> : null}</td>
                      </tr>
                    ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <div className="grid">
        <Panel title="入库规模" meta={<span className="num">{fmtNumber(totalRows)} 行</span>} className="span-5">
          <ol className="hbars">
            {counts.map(([table, n]) => (
              <li key={table}>
                <span className="hbars__name">{TABLE_LABELS[table] ?? table}</span>
                <Bar value={n} max={maxCount} tone="ink" />
                <span className="num">{fmtNumber(n)}</span>
              </li>
            ))}
          </ol>
        </Panel>

        <Panel title="版次" meta={<span className="num">{manifest.editions.length} 期</span>} className="span-7">
          <ol className="editions">
            {manifest.editions.map(e => (
              <li key={e.date}>
                <Link to={e.date === manifest.editionDate ? '/pulse' : `/pulse?ed=${e.date}`}>
                  <span className="num nowrap">{e.date}</span>
                  <span className="editions__headline">{e.headline}</span>
                  <span className="num muted nowrap">{e.opportunityCount} 机会</span>
                </Link>
              </li>
            ))}
          </ol>
        </Panel>
      </div>

      <Panel title="公开数据" meta={<span className="num">v{manifest.schemaVersion} · SHA-256</span>} id="open-data">
        <div className="table-scroll">
          <table className="data-table files">
            <thead>
              <tr>
                <th>路径</th>
                <th className="r">大小</th>
                <th>SHA-256</th>
                <th className="nowrap">更新</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <a className="mono" href="/data/manifest.json">
                    /data/manifest.json
                  </a>
                </td>
                <td className="r muted">—</td>
                <td className="mono muted">—</td>
                <td className="num nowrap">{fmtSaoPaulo(manifest.generatedAt)}</td>
              </tr>
              {files.map(([path, entry]) => (
                <tr key={path}>
                  <td>
                    <a className="mono" href={`/${path}`}>
                      /{path}
                    </a>
                  </td>
                  <td className="r num nowrap">{fmtBytes(entry.bytes)}</td>
                  <td className="mono muted" title={entry.sha256}>
                    {entry.sha256.slice(0, 12)}
                  </td>
                  <td className="num nowrap">{fmtSaoPaulo(entry.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
