---
status: ready
owner: engineering
updated: 2026-12-04
summary: Rockmount 巴西商业情报公网看板（rockmount.lemonation.cloud）四层架构、静态快照契约、事实闸门与前后端实施规格
---

# Rockmount 巴西商业情报公网看板规格（`apps/intel-web`）

## 1. 背景与目标

### 业务背景
`packages/market-intel` 已完成巴西 14 个公域数据源采集底座（官方宏观/海关/地理/合规 + 电商榜单/搜索趋势 + FastMoss 巴西 9 端点）并正在叠加 Phase 2 量化多因子层（`002_factors.sql`）。当前数据只停留在本地 SQLite 与 CLI，缺少一个面向客户与潜在客户的公网可视化展示与日常使用入口。

### 目标
在仓库内建设 **Rockmount** 品牌的巴西商业情报公网看板，部署于自有服务器公网域名 **`https://rockmount.lemonation.cloud`**，以**简体中文**为主（保留巴西商品名、州/市镇名、NCM、达人/店铺等原文专有名词）：

1. **证明跨层数据能力**：通过「供给先行（Comex Stat / BCB）→ 需求与合规（Mercado Livre / Google Trends / Shopee / ANVISA）→ 社媒实盘与价格锚点（FastMoss / Amazon BR / Buscapé）→ 地域消费力（IBGE 5,571 市镇 + CEP）→ 多因子机会打分」的完整因果链，直观体现 Rockmount 与普通单平台榜单工具的代差。
2. **让人愿意每天回来用**：遵循**“事实交给代码，叙事交给模型 + 事实闸门”**原则，每日发布可归档的巴西商情版次与交互小工具，兼具行业名片与实用价值。
3. **长期可维护、可扩展**：采用纯静态前端 + 版本化 JSON 快照架构，零侵入现有 `apps/assistant`、`apps/ops`、`apps/scheduler` 生产运行与发布包，并为未来多国市场、快慢轨刷新和客户专属私域叠加预留干净抽象。

---

## 2. 范围

### 要做什么

#### 2.1 五大面向用户的核心能力
- [ ] **每日「巴西商情脉搏」（Daily Pulse）**：每日定时产出可归档版次，提炼 3–5 条跨源异动与核心判断，每条结论绑定可溯源的事实编号（`factId`）与原始多源证据。
- [ ] **多因子「先发机会雷达」（Multi-Factor Discovery）**：展示 Phase 2 产出的 9 维正交因子与综合机会分（`F_composite_opportunity`），支持穿透查看单个概念/商品/达人/店铺的因子拆解（`inputs_json`）、跨平台价格锚点与关联爆款视频。
- [ ] **「巴西 5,571 市镇消费力地图 + 实时 CEP 邮编侦察」**：展示巴西 27 州及头部市镇人口、真实人均月收入（BRL）与 A–E 消费力分级；用户输入任意 8 位巴西 CEP，即可实时查询所属州/市镇、收入层级与全巴西百分位排名。
- [ ] **「巴西实时定价 & 盈亏沙盘」**：挂载当日 BCB 真实 `USD/BRL` 汇率（及换算参考）与对应品类在 FastMoss / Amazon BR / Buscapé 的真实成交价格带，支持用户调节成本、物流、佣金、退货率与售价，纯前端实时计算净利率、保本 ROI 及在竞品价格带中的定位。
- [ ] **「数据管线实时心跳 & 开放数据契约」**：透明展示 14 个连接器的最新采集状态、覆盖量、时间戳与诚实的 `blocked` 边界；同步输出 `/data/latest.json` 与 `/llms.txt` 供外部工具或 Agent 读取。

#### 2.2 四层仓库架构与隔离
- [ ] **发布层（`packages/market-intel/publish/`）**：纯 Node 24 实现，零新增根依赖，包含：
  - `contract.ts`：公开快照 JSON 唯一类型契约（带 `schemaVersion: "1.0"` 与 `market: "BR"`）。
  - `exporter.ts`：确定性从 SQLite 导出拆片 JSON 快照、5,571 市镇紧凑索引、历史归档版次及 `llms.txt`。
  - `briefing.ts`：慢轨每日简报生成器——代码先组装带 `factId` 的结构化 `BriefingEvidencePack`，再调用可配置 OpenAI 兼容模型生成简体中文洞察；支持 `--no-llm` 及离线确定性回退。
  - `fact-gate.ts`：发布前硬闸门——校验简报内数字/百分比与 `BriefingEvidencePack` 一致性，并扫描零 PII、零凭据、零本机绝对路径、零内部租户名。
  - `cli.ts`：统一步骤入口（支持导出、简报生成、闸门校验与 dry-run）。
- [ ] **前端应用（`apps/intel-web/`）**：独立前端子包，自带 `package.json`、`package-lock.json` 与 `tsconfig.json`，输出纯静态 `dist/`；只通过抽象 `DataProvider` 消费 `packages/market-intel/publish/contract.ts` 定义的静态 JSON。
- [ ] **部署与运维（`deploy/intel-web/`）**：提供 `rockmount.lemonation.cloud` 的 Caddy 配置模板、前端静态发布脚本与数据快照定时推送脚本（前后端发布解耦）。
- [ ] **仓库隔离改造**：
  - 根 `tsconfig.json` 将 `apps/intel-web` 加入 `exclude`；
  - `deploy/build-release.sh` 在构建 Mac 生产发布包时剔除 `apps/intel-web`，确保 `assistant`/`ops` 发布包体积与依赖图不变；
  - `.github/workflows/ci.yml` 保持原 `test` job 不变，新增独立的 `intel-web` 构建与类型检查 job。

### 明确不做什么（边界）
- **不暴露任何私域/客户数据**：严守 SSOT A32 与多租户边界；公网站点与快照包**绝不包含**任何客户 SQLite、客户订单、买家 PII、租户标识、飞书信息或 `ops.sock` 数据。
- **不将采集凭据上传公网服务器**：FastMoss 等外部凭据仅留本机仓外 `~/.rockmount/credentials/`；公网服务器只托管纯静态文件与脱敏 JSON 快照。
- **V1 不搭建公网动态后端或登录系统**：实时 CEP 查询由浏览器直接调用支持 CORS 的巴西官方免费接口（BrasilAPI，回退 ViaCEP）拿到 IBGE 市镇码后，与静态下发的 5,571 市镇紧凑索引本地关联；客户端仅在 `DataProvider` 层预留未来叠加私域接口的扩展点。
- **不在根 `package.json` 引入任何前端依赖**：所有前端构建依赖严格收敛在 `apps/intel-web/package.json`。
- **不在本规格中预设前端视觉方案**：不指定配色、字体、布局草图或具体视觉参考，将信息架构与视觉美学决策完整交由负责 `apps/intel-web/` 的前端设计实现方（Claude Opus 5.5）自主完成。

---

## 3. 公开静态快照契约（v1.0）

输出目录结构（对应站点 `/data/` 与根路径 `/llms.txt`）：

| 文件 | 更新节奏 | 职责与主要字段 |
|---|---|---|
| `/data/manifest.json` | 每次发布 | `schemaVersion`、`market`（`"BR"`）、`editionDate`、`generatedAt`、各切片校验和/更新时间、历史版次索引 `editions[]` |
| `/data/briefing.json` | 每日慢轨 | 今日商情标题、执行摘要、3–5 条跨源异动卡片（每条含 `factIds[]` 与证据快照）、`generatorMode`（`llm` \| `deterministic`）、`factGatePassed` |
| `/data/macro.json` | 每日（预留快轨） | BCB `USD/BRL` PTAX / Selic / IPCA 最新值与历史时序；Comex Stat 中国→巴西月度 NCM 进口 FOB 与环比激增信号 |
| `/data/factors.json` | 每日 | `F_composite_opportunity` 综合机会榜、9 维正交因子截面分布、实体因子明细与 `inputs` 溯源、历史趋势点 |
| `/data/catalog.json` | 每日 | 跨平台商品与价格带统计（FastMoss / Amazon BR / Buscapé）、上升热搜（Mercado Livre / Google Trends / Shopee）、爆款视频、头部达人与本土店切片、ANVISA 合规摘要 |
| `/data/geo-states.json` | 低频 | 27 州（含 DF）人口、人均月收入 BRL、A–E 分级分布与排名 |
| `/data/geo-municipalities.json` | 低频 | 5,571 市镇紧凑列式索引（键为 7 位 IBGE 码，gzip 目标 < 250 KB），支撑前端零延迟 CEP 关联 |
| `/data/health.json` | 每次发布 | 14 个连接器最新运行状态（`ok` / `partial` / `blocked` / `error`）、HTTP 状态、抓取行数、耗时与诚实受限原因 |
| `/data/editions/YYYY-MM-DD.json` | 每日归档 | 精简版每日快照（`briefing` + `macro` 摘要 + `factors` Top 榜单），支持历史版次切换 |
| `/llms.txt` | 每次发布 | 纯文本站点说明、当日核心指标与 JSON 端点索引 |

### 长期扩展锚点
1. **多市场**：所有快照顶层含 `market: "BR"`，后续扩展新国家只需增加 `/data/<market>/...` 命名空间。
2. **快慢轨解耦**：`macro.json`、`health.json` 与 `briefing.json`、`geo-municipalities.json` 物理拆分，未来高频刷新汇率或热搜时只覆盖单个小文件，无需重新构建前端。
3. **前端数据抽象**：`apps/intel-web/` 仅通过 `DataProvider` 接口读取快照，便于未来按需挂载受鉴权的客户私有叠加层，同时保持公开静态站零后端依赖。

---

## 4. 前后端实施分工与协作边界

本规格分两个独立 PR 落地（在 Phase 2 多因子引擎合入 `main` 之后启动）：

1. **阶段 3A（数据发布与部署底座，由执行模型实现）**：
   - 落地 `packages/market-intel/publish/` 全部模块、完整离线单测、真实库端到端导出验证，以及 `deploy/intel-web/` 部署与 Caddy 模板；
   - 同步完成根 `tsconfig.json`、`deploy/build-release.sh` 与 `.github/workflows/ci.yml` 的隔离更新；
   - 用本机真实采集的巴西数据库导出脱敏快照样本供阶段 3B 使用（脱敏裁剪版 fixture 入测试集，完整真实快照仅本地挂载不入库）。
2. **阶段 3B（前端全权创作，由 Claude Opus 5.5 实现）**：
   - 仅向前端实现方提供：① 本文档第 1–3 节的业务定位、5 大核心能力命题与工程约束；② `packages/market-intel/publish/contract.ts` 与本机导出的真实快照 JSON；
   - **明确不提供**配色、字体、页面线框、模块排布草图或其它站点的外观模仿指令，由前端实现方独立对标成熟一流数据/情报站点完成视觉与交互设计；
   - 巴西地理底图数据必须打包或自托管于站点静态资源内，不依赖脆弱的第三方运行时外链。
3. **阶段 3C（视觉验收与上线）**：
   - 使用真实快照构建 `apps/intel-web/`，在真实浏览器中全分辨率验收桌面端与移动端界面、实测 CEP 实时查询与盈亏沙盘交互；
   - `rockmount.lemonation.cloud` DNS 就绪后部署至自有静态托管服务器并配置 `/healthz` 与定时快照推送。

---

## 5. 验收标准（怎么算做完）

### 阶段 3A（发布引擎与隔离）
- [ ] `node packages/market-intel/publish/cli.ts --db <real-db> --out <dir> --no-llm` 在真实采集库上成功导出全部 10 类契约文件，且 `geo-municipalities.json` gzip 后小于 250 KB。
- [ ] `fact-gate.ts` 单测覆盖：编造未在 `BriefingEvidencePack` 中出现的数字时闸门拒绝并触发回退；注入模拟 CPF/邮箱/API Key/本机绝对路径/租户标识时闸门报错拦截。
- [ ] 根仓 `npm test` 全部通过；`deploy/build-release.sh` 产出的发布包不含 `apps/intel-web/` 且既有启动前检查全绿。

### 阶段 3B & 3C（前端与公网交付）
- [ ] `apps/intel-web/` 可通过独立命令完成类型检查与纯静态生产构建（`dist/` 可直接由 Caddy `file_server` 托管，无服务端运行依赖）。
- [ ] 所有图表、榜单、因子、简报、健康度均由 `/data/*.json` 真实数据渲染，无硬编码假数据；当某连接器为 `blocked` 或部分字段缺失时界面优雅降级且如实提示。
- [ ] 实测输入真实巴西 8 位 CEP（如 `01310-100`）可实时查出对应市镇与 IBGE 收入分层；调节定价盈亏沙盘滑块可实时更新保本 ROI、净利率及竞品价格带定位。
- [ ] 桌面端与移动端真实浏览器截图验收无文字截断、图表重叠、横向溢出或布局错位。
- [ ] `https://rockmount.lemonation.cloud/` 与 `/healthz`、`https://rockmount.lemonation.cloud/data/manifest.json`、`/llms.txt` 公网 HTTPS 均返回 200 OK，安全扫描确认零凭据/零 PII。

---

## 6. 影响的口径或契约

- 不修改任何现有 `docs/contracts/` 或 `packages/tools/engine-entrypoints.ts` 生产运行契约。
- 新增公开数据契约真理源：`packages/market-intel/publish/contract.ts`（在阶段 3A 落地）。

---

## 7. 待确认问题（Open Questions）

无（品牌 `Rockmount`、域名 `rockmount.lemonation.cloud`、语言 `简体中文`、纳入每日 AI 商情简报、仓库内独立子包方案均已于 2026-12-04 拍板确认）。
