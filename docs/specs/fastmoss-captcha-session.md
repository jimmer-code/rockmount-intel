---
status: done
owner: engineering
updated: 2026-12-04
summary: FastMoss 风控验证码（腾讯点选）的自动过检服务：视觉模型识别 + 真实浏览器点击，让 market-intel 采集全自动跑通，不再依赖人工接管。
---

# FastMoss 验证码自动过检服务

## 1. 背景与目标

- FastMoss 的登录态 API 会被风控随机拦下：端点返回 `MSG_SAFE_0001`，前端弹出腾讯防水墙「按顺序点选图标」验证码。此前每次都要人工去浏览器里点一次，采集无法无人值守。
- 目标：用视觉模型替代人工点击，把「弹验证码 → 人工过检」这一步自动化，market-intel 连接器被拦时自我恢复。

## 2. 范围

### 要做什么

- [x] 通用验证码内核 `packages/visual-captcha`：抽离站点无关的 `ChallengeAdapter`（当前含 `tencent-icon`）、通用自动求解循环、带 TTL 的交互会话池与零依赖 stdio MCP Server（`captcha_open` 返回原生 PNG 截图给当前 Harness 自己看图，`captcha_click` 提交坐标，实现零 API Key 的跨 Harness 复用）。
- [x] 本地服务 `apps/fastmoss-session`：FastMoss 薄站点壳，提供 HTTP API（`POST /ensure`、`GET /session`、`GET /health`）+ CLI（`serve` / `mcp` / `ensure` / `status`）。
- [x] 过检流程：探测 gate（`saleRank` 是否还返回 `MSG_SAFE_0001`）→ 被拦则刷新登录态拿 `fd_tk` → 有头 Chrome 打开 saleslist → 等站点自己弹验证码（25s 未弹则注入腾讯 SDK 手动拉起）→ 交互模式把截图交给当前 Harness 定位，无人值守模式调视觉 HTTP API 定位 → 拟人节奏点击 + OK → 失败自动重试（上限 5 轮）。
- [x] ticket 处理：站点自弹时前端自行提交 `/api/captcha/verify`；注入拉起时服务代位提交（challenge id 取自 `MSG_SAFE_0001` 响应的 `data.id`）。
- [x] 通过后把 `FASTMOSS_COOKIE=fd_tk=...` 写回 `~/.rockmount/credentials/fastmoss.env`（保持 0600）。
- [x] 无人值守视觉后端收敛为纯视觉接口（`gemini-api` CLI → `GEMINI_API_KEY` REST → OpenAI 兼容 REST → `VISION_CMD` 逃生舱），移除重型 Agent CLI 反向 spawn，并以模块级单例保持 `ChainVision` 跨请求状态。
- [x] 连接器集成：`packages/market-intel/connectors/fastmoss.ts` 被拦时自动 `POST /ensure` 并重试一次采集；`FASTMOSS_SESSION_DISABLE=1` 关闭。

### 明确不做什么（边界）

- 不做滑块/文字点选等其他题型（实测 FastMoss 当前只有图标点选 subcapclass 2408）。
- 不在连接器里内置任何反爬绕过逻辑：过检只发生在这个独立本地服务中，语义等同把人工操作自动化。
- 不对外暴露服务：只绑定 `127.0.0.1`。
- 不存储/转发凭据到任何地方；凭据只落在本机 env 文件。
- 服务常驻方式（launchd/cron）不在本需求内，暂由使用方按需 `npm run fastmoss-session:serve` 启动。

## 3. 验收标准（怎么算做完）

- [x] `node apps/fastmoss-session/cli.ts ensure` 在 gate 关闭时一次调用后返回 `status: verified`（2026-12-04 实测通过，`solved: true`）。
- [x] `--force` 模式在 gate 已放行时也能完整走一遍浏览器求解流程并返回 `verified`（实测 `attempts: 4`）。
- [x] 无验证码状态下 `ensure` 直接返回 `alreadyValid: true`，不启动浏览器。
- [x] `node packages/market-intel/runner.ts --sources fastmoss` 全端点拿到真实数据，`captchaOrWafEndpoints` 为空（实测 31 items / 71 signals）。
- [x] headless Chromium 被 EdgeOne 拦截页挡住时默认走有头模式；验证成功导致的页面跳折不误报失败（gate 探活为最终裁决）。
- [x] `npm test`（typecheck + 528 单测）全绿。

## 4. 影响的口径或契约

- 连接器 `meta` 新增字段：`sessionServiceEnsure`（`verified` / `unavailable` / `failed:<reason>`）与 `captchaBypassAttempted`，仅采集诊断用，不入库字段口径。
- 无其他字段/契约变更。

## 5. 待确认问题（Open Questions）

- [ ] 放行窗口的实际 TTL 未知（实测至少几十分钟）。若过期频繁，考虑 launchd 常驻 + 定时 `ensure` 预热；需要观察一段时间后定。
- [ ] 有头模式会在 Mac mini 桌面弹出 Chrome 窗口。若未来要纯后台运行，需研究 headless 过 EdgeOne 的办法（指纹补丁或 undetected 模式），目前不阻塞。
