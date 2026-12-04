# Market Intel 使用指南 / Developer Guide

## 中文

`packages/market-intel` 是 Rockmount 的巴西市场情报 SQLite 存储与采集层。它只依赖 Node 24 内置模块（含 `node:sqlite`），不引入额外 npm 依赖。默认数据库路径：

```bash
~/.rockmount/ops/analytics/market-intel.db
# 也可用 RM_MARKET_INTEL_DB 或 --db 覆盖
```

数据库文件/目录权限分别为 `0600`/`0700`；所有写入均通过幂等 upsert，重复采集会更新同一自然键而不是制造重复行。

### 1. Schema 速览

| 表 / 视图 | 内容 |
|---|---|
| `fetch_runs` | 每次采集审计：来源、状态、HTTP 状态、抓取/落库行数、错误摘要 |
| `geo_regions` | IBGE 国家/大区/州/市镇，含人口、人均收入、收入层级 |
| `geo_cep_cache` | CEP 缓存：州、市镇、街区、经纬度、IBGE 市镇码 |
| `macro_series` | 宏观时间序列：USD/BRL、Selic、IPCA、Comex 等 |
| `market_items` | 商品、广告、关键词、投诉等跨来源市场条目（按 snapshot 保留历史） |
| `market_signals` | 上升搜索词、病毒话题、广告 hook、价格异动等信号 |
| `v_latest_market_items` | 每个 `(source, item_type, external_id)` 的最新快照 |
| `v_source_health` | 每个来源最近一次运行的健康状态 |
| `entity_aliases`（`002_factors.sql`） | 概念/品牌/创作者/店铺/地区别名与 NCM 前缀映射 |
| `market_factors`（`002_factors.sql`） | 标准面板因子：实体 × 因子 × snapshot_date，含 raw/zscore/rank_pct |
| `v_latest_factors` | 每个实体-因子的最新因子快照 |
| `v_latest_opportunity_board` | 最新 `F_composite_opportunity` 概念机会榜 |

### 2. 运行采集 CLI

```bash
# 查看已注册连接器
node packages/market-intel/runner.ts --list

# 采集默认来源到指定数据库
node packages/market-intel/runner.ts --db /tmp/market-intel.db --limit 20

# 只跑指定来源，并覆盖关键词/CEP
node packages/market-intel/runner.ts \
  --db /tmp/market-intel.db \
  --sources shopee_br \
  --keywords 'skincare,fone bluetooth,air fryer' \
  --ceps '01310100,22041001' \
  --limit 20

# 采集后立即计算因子
node packages/market-intel/runner.ts --db /tmp/market-intel.db --limit 20 --with-factors

# 不重新采集，只基于已有 SQLite 内容重算因子（幂等 upsert）
node packages/market-intel/runner.ts --db /tmp/market-intel.db --factors

# 查看行数与最近运行健康状态
node packages/market-intel/runner.ts --db /tmp/market-intel.db --health
```

CI/脚本中建议显式指定 `--db`；不要提交真实数据库、CSV/XLSX 导出或含客户数据的日志。

### 3. 用 `query.ts` 查询（推荐）

```ts
import { MarketIntelStore } from './db.ts';
import {
  crossSourcePriceComparison,
  healthReport,
  latestMacroRates,
  lookupCepWithRegion,
  entityScorecard,
  factorHistory,
  opportunityBoard,
  recentSignals,
  stateOverview,
  topFactors,
  topMarketItems,
} from './query.ts';

const store = new MarketIntelStore('/tmp/market-intel.db');
try {
  console.log(lookupCepWithRegion(store, '01310-100'));
  console.log(stateOverview(store));              // 固定返回 27 个州/联邦区
  console.log(latestMacroRates(store));           // 每个 seriesKey 最新值
  console.log(topMarketItems(store, {
    keyword: 'vitamina c',
    itemType: 'product',
    minPriceBrl: 30,
    maxPriceBrl: 100,
    limit: 20,
  }));
  console.log(crossSourcePriceComparison(store, 'vitamina c'));
  console.log(recentSignals(store, { signalType: 'rising_query', sinceDate: '2026-12-01' }));
  console.log(topFactors(store, { factorName: 'F_tiktok_velocity', entityType: 'concept', limit: 10 }));
  console.log(opportunityBoard(store, 10));
  console.log(entityScorecard(store, 'concept', 'skincare_serum'));
  console.log(factorHistory(store, 'concept', 'skincare_serum', 'F_composite_opportunity'));
  console.log(healthReport(store));
} finally {
  store.close();
}
```

这些函数全部是只读、强类型、参数化 SQL；`keyword` 中的 `%`、`_` 和反斜杠会按字面量转义，不会变成 LIKE 通配符。


### 3.1 Phase 2 多因子引擎（`002_factors.sql`）

`factors.ts` 在采集底座之上提供 9 个透明、确定性的内置因子。CLI 输出的 `factorHighlights` 会包含概念机会榜、前 5 个州、前 5 个创作者和前 5 个店铺；重复执行 `--factors` 只会更新同一 `(entity_type, entity_key, factor_name, snapshot_date)` 自然键，不会增加重复行。

| 因子 | 实体 | 方向 | 口径摘要 |
|---|---|---|---|
| `F_tiktok_velocity` | concept | +1 | FastMoss 商品/视频信号：`log1p(totalEstUnits) + 0.5 * multiListCount + 0.15 * log1p(totalVideoViews)` |
| `F_cross_platform_gap` | concept | +1 | TikTok 存在感/强度减去 Amazon BR、Buscapé、Mercado Livre、Shopee BR 的传统货架饱和度；正值表示 TikTok 势能领先货架饱和 |
| `F_price_premium` | concept | +1 | `fastmossAvgPriceBrl / shelfBenchmarkAvgPriceBrl`；仅在 FastMoss 与 Amazon BR/Buscapé 至少一侧基准都有正价格时计算，`inputs` 附最新 BCB PTAX |
| `F_import_supply_wave` | concept | +1 | `comex_import_usd_ncm_*` 月度 FOB 序列经 NCM 前缀映射后的 MoM 增长率 |
| `F_anvisa_compliance_density` | concept | +1 | 匹配概念的 ANVISA 监管/注册条目数 |
| `F_reclame_risk` | concept / brand | -1 | Reclame Aqui 投诉与主题风险；来源被阻断或没有记录时**不伪造 0 值因子** |
| `F_geo_income_index` | region | +1 | 州内市镇人口加权月均收入（BRL），必要时回退州级行 |
| `F_geo_addressable_pool` | region | +1 | `log10(totalPopulation * weightedAvgIncomeBrl)` |
| `F_creator_efficiency` / `F_shop_momentum` | creator / shop | +1 | FastMoss `creator:*` / `shop:*` 信号：`log1p(volume) + 0.5 * log1p(score)` |
| `F_composite_opportunity` | concept | +1 | 已出现因子 zscore 的透明加权平均：`0.35 velocity + 0.25 gap + 0.20 import + 0.10 premium + 0.10 anvisa - 0.15 reclame`；按实际存在因子的绝对权重和重新归一化，缺失来源不会按 0 分惩罚 |

`resolveConcepts` 使用 `entity_aliases` 中的 `contains`/`exact`/`category`/`ncm_prefix` 规则做确定性概念识别；`normalizeCrossSection` 在每个 `(entity_type, factor_name, snapshot_date)` 截面内计算总体标准差 zscore 与 0..100 百分位，`direction = -1` 时低原始值得到更高百分位，单样本固定为 50。

### 4. 直接用 `sqlite3` 查询

```bash
sqlite3 -header -column /tmp/market-intel.db "
SELECT source, title, price_brl, rank
FROM v_latest_market_items
WHERE title LIKE '%vitamina c%'
ORDER BY price_brl
LIMIT 20;
"

sqlite3 -header -column /tmp/market-intel.db "
SELECT source, COUNT(*) AS n, ROUND(AVG(price_brl),2) AS avg_brl
FROM v_latest_market_items
WHERE price_brl IS NOT NULL
GROUP BY source
ORDER BY avg_brl;
"
```

### 5. 新增一个连接器

连接器实现应控制在 `connectors/<name>.ts` 一个文件内：

1. 实现并导出 `MarketConnector`：`id`、`label`、`tier`、`defaultEnabled`、`collect(ctx)`。
2. 只返回 `ConnectorOutput`；不要直接写 SQLite，持久化由 `runner.ts`/`db.ts` 统一处理。
3. 所有 HTTP 请求走 `ctx.http`，尊重 `ctx.limit`、`ctx.keywords`、`ctx.ceps`。
4. 不绕过登录墙、CAPTCHA、WAF 或反爬验证；检测到后用 `blocked` 诚实上报。
5. 为该连接器写离线单测（mock `HttpClient`，禁止测试访问真实网络）。
6. 中央注册表 `connectors/index.ts` 由集成 owner 统一加入该连接器，避免并行开发冲突。

### 6. Shopee Brazil 连接器说明

`connectors/shopee-br.ts` 使用无凭据公开 JSON 端点：类目树、搜索 hint、搜索 guidance，并尝试公开 `search_items` 商品端点。它**不会**构造反爬 token、使用 CAPTCHA solver、绕过登录墙或伪造验证状态。若 Shopee 返回 `403`、验证码/WAF HTML、登录/验证跳转或 `error: 90309999`，连接器返回 `status: 'blocked'` 并保留 `reason`/`httpStatus`。在商品端点被反爬拦截但搜索 hint 仍开放的常见情况下，已解析的公开搜索信号仍会随输出落库，便于区分“部分公开数据可见”和“商品端点被阻断”。

### 7. 凭据约定

- Fastmoss 或其他私有来源凭据放在本机：`~/.rockmount/credentials/fastmoss.env`。
- 文件权限建议 `chmod 600`，只在运行时加载：
  ```bash
  set -a
  . ~/.rockmount/credentials/fastmoss.env
  set +a
  ```
- **绝不**把 `.env`、API key、cookie、token、客户数据库或报表提交进 git。
- `shopee_br` 当前公开采集路径不需要也不应读取 Fastmoss 凭据。

---

## English

`packages/market-intel` is Rockmount's SQLite-backed Brazil market intelligence store and collector layer. It uses Node 24 built-ins only, including `node:sqlite`, and adds no npm dependency. The default database is `~/.rockmount/ops/analytics/market-intel.db`; override it with `RM_MARKET_INTEL_DB` or `--db`.

Database directories/files use `0700`/`0600` permissions. Writes are idempotent upserts keyed by natural composite keys, so repeated runs update snapshots instead of duplicating rows.

### Schema at a glance

- `fetch_runs`: collection audit log and source health facts.
- `geo_regions`: IBGE regions/states/municipalities with population and income fields.
- `geo_cep_cache`: normalized CEP cache with municipality, neighborhood and coordinates.
- `macro_series`: FX, interest-rate, inflation and trade time series.
- `market_items`: historical cross-source products/ads/keywords/etc.
- `market_signals`: rising queries, hashtags, hooks, price moves and regulatory notes.
- `v_latest_market_items`: latest snapshot per external item.
- `v_source_health`: latest run per source.
- `entity_aliases` / `market_factors` (`002_factors.sql`): concept aliases and the panel factor store.
- `v_latest_factors` / `v_latest_opportunity_board`: latest factor rows and composite concept ranking.

### Collector CLI

```bash
node packages/market-intel/runner.ts --list
node packages/market-intel/runner.ts --db /tmp/market-intel.db --limit 20
node packages/market-intel/runner.ts --db /tmp/market-intel.db --sources shopee_br --keywords 'skincare,fone bluetooth'
node packages/market-intel/runner.ts --db /tmp/market-intel.db --with-factors
node packages/market-intel/runner.ts --db /tmp/market-intel.db --factors
node packages/market-intel/runner.ts --db /tmp/market-intel.db --health
```

Prefer explicit `--db` paths in automation. Never commit production databases, report exports, or customer-bearing logs.

### Typed queries

Use [query.ts](./query.ts) for read-only analytical access:

- `lookupCepWithRegion(store, cep)`
- `stateOverview(store)` — always returns Brazil's 26 states + Distrito Federal
- `latestMacroRates(store)`
- `topMarketItems(store, opts)`
- `crossSourcePriceComparison(store, keyword)`
- `recentSignals(store, opts)`
- `healthReport(store)`
- `topFactors(store, opts)`
- `opportunityBoard(store, limit)`
- `entityScorecard(store, entityType, entityKey, snapshotDate?)`
- `factorHistory(store, entityType, entityKey, factorName, limit?)`

All predicates are parameterized. LIKE wildcards in user supplied keywords are escaped as literals.


### Factor engine

`factors.ts` implements the Phase 2 quantitative layer on top of `002_factors.sql`. It seeds deterministic PT-BR/EN concept aliases (including NCM prefixes), computes source-honest factors, normalizes every `(entity_type, factor_name, snapshot_date)` cross-section, and upserts rows idempotently. Use `--with-factors` after collection or `--factors` to recompute from an existing database without network access.

Built-ins: `F_tiktok_velocity`, `F_cross_platform_gap`, `F_price_premium`, `F_import_supply_wave`, `F_anvisa_compliance_density`, `F_reclame_risk`, `F_geo_income_index`, `F_geo_addressable_pool`, `F_creator_efficiency`, `F_shop_momentum`, plus the `F_composite_opportunity` weighted concept score. The composite divides by the sum of absolute weights for factors that are actually present, so a blocked or missing source is omitted rather than fabricated as a zero. `F_reclame_risk` uses `direction = -1`; lower risk receives a higher percentile.

### Direct SQLite

```bash
sqlite3 -header -column /tmp/market-intel.db \
  "SELECT source,title,price_brl FROM v_latest_market_items WHERE price_brl IS NOT NULL LIMIT 20;"
```

### Adding a connector

Keep the implementation in one `connectors/<name>.ts` file: implement `MarketConnector`, use `ctx.http`, honor context limits/seeds, return `ConnectorOutput`, and write offline mock-HTTP tests. Do not write SQLite directly and never bypass login, CAPTCHA, WAF or anti-bot controls. The central registry edit in `connectors/index.ts` is intentionally owned by the integrator to avoid parallel-worktree conflicts.

### Shopee Brazil

`shopee-br.ts` consumes unauthenticated public JSON endpoints and reports anti-bot gates honestly. It does not create anti-crawler tokens, solve CAPTCHAs, use cookies to evade controls, or bypass login walls. `403`, verification redirects, WAF HTML, or Shopee `error: 90309999` produce `blocked` with a machine-readable reason. If public search hints remain accessible while product search is gated, those already parsed public signals are still returned for persistence.

### Credentials

Private source credentials belong only in local files such as `~/.rockmount/credentials/fastmoss.env` (`chmod 600`). Never commit `.env` files, API keys, cookies, tokens, real customer databases, or report exports. The public Shopee BR path does not need Fastmoss credentials.
