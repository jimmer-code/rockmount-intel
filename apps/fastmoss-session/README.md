# FastMoss Session Service & Visual Captcha MCP

FastMoss 的风控（腾讯防水墙）会对登录态的 API 请求弹出人工验证：API 返回 `MSG_SAFE_0001`，前端弹出「按顺序点击图标」的点选验证码。

本服务基于通用验证码包 [packages/visual-captcha](../../packages/visual-captcha/index.ts) 构建，提供两种接入模式：
- **MCP Server（推荐给任意 AI Harness）**：控制反转模式——打开浏览器并把验证码截图直接作为 MCP 原生 `image` 返回给当前 Harness，由当前模型自己看图算坐标，再调 `captcha_click` 提交点击。**零额外 API Key、不挑 Harness、无重型子进程探测链**。
- **本地 HTTP / CLI（给无人值守爬虫）**：`market-intel` 连接器被拦时自动 `POST /ensure`，通过标准 Vision HTTP API（`gemini-api` / `gemini-rest` / OpenAI 兼容端点）完成自动点击并写回 cookie。

## 架构分层

- `packages/visual-captcha/`（站点无关通用内核）：
  - `adapters/tencent-icon.ts`：腾讯防水墙点选图标适配器（未来接入极验、滑块等只需新增 `ChallengeAdapter`）。
  - `vision.ts`：无人值守纯视觉后端（`gemini-api` / `gemini-rest` / `openai` / `custom-cmd`），模块级单例缓存 `ChainVision` 状态。
  - `solver.ts`：通用自动求解循环 `solveChallenge`。
  - `session-store.ts`：带 TTL 回收的交互式两步会话管理器。
  - `mcp-server.ts`：零依赖标准 MCP stdio server。
- `apps/fastmoss-session/`（FastMoss 薄站点壳）：
  - `browser-session.ts`：`fd_tk` 登录、gate 探活、手动注入腾讯 SDK、提交 `/api/captcha/verify`、写回 `~/.rockmount/credentials/fastmoss.env`（0600）。
  - `server.ts` / `cli.ts`：暴露 `serve`（HTTP）、`mcp`（stdio MCP）、`ensure`、`status`。

## 接入任意 Harness（MCP Server）

在 Claude Code / Codex / Cursor / Kimi / Antigravity 等任意支持 MCP 的 Harness 里配置 stdio server：

```json
{
  "mcpServers": {
    "visual-captcha": {
      "command": "node",
      "args": ["/absolute/path/to/rockmount/apps/fastmoss-session/cli.ts", "mcp"]
    }
  }
}
```

暴露的工具：

| Tool | 用途 |
|---|---|
| `captcha_open` | 传 `{ "site": "fastmoss" }` 或通用 `{ "url": "https://...", "adapter": "tencent-icon" }`，返回 `sessionId` + 原生 PNG 截图（由当前 Harness 自己看图） |
| `captcha_click` | 传 `{ "sessionId": "...", "points": [{"x": 100, "y": 120}, ...] }`，执行拟人点击 + 校验；通过后自动写回 cookie 并关浏览器，失败则返回刷新后的下一张 PNG |
| `captcha_close` | 主动关闭会话并释放浏览器 |
| `site_session_status` | 查看指定站点的凭据、gate 放行状态与无人值守视觉后端链 |
| `site_session_ensure` | 兜底自动模式：调用配置的 Vision HTTP API 自动完成验证（适合无人值守或会拒答验证码控件的模型） |

## 无人值守模式（HTTP / CLI）

```bash
# 启动常驻 API（默认 127.0.0.1:8737）
node apps/fastmoss-session/cli.ts serve

# 启动 MCP stdio server
node apps/fastmoss-session/cli.ts mcp

# 一次性手动过检（调试用，--force 跳过已放行检查）
node apps/fastmoss-session/cli.ts ensure [--force]

# 查看凭据与放行状态
node apps/fastmoss-session/cli.ts status
```

HTTP API（供 `packages/market-intel/connectors/fastmoss.ts` 自动调用）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 存活探测 |
| GET | `/session` | 凭据与放行状态 |
| POST | `/ensure` | 确保会话已放行；`{"force": true}` 强制重新验证 |

## 配置（均为可选环境变量）

通用变量支持 `VISUAL_CAPTCHA_*` 前缀，同时向下兼容原 `FASTMOSS_VISION_*` 变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `FASTMOSS_SESSION_PORT` | `8737` | HTTP API 端口 |
| `VISUAL_CAPTCHA_VISION` / `FASTMOSS_VISION` | `auto` | 无人值守视觉后端：`auto` / `gemini-api` / `gemini-rest` / `openai` |
| `VISUAL_CAPTCHA_VISION_BASE_URL` / `FASTMOSS_VISION_BASE_URL` | `https://api.openai.com/v1` | OpenAI 兼容视觉端点（可接 OpenRouter / 硅基流动 / 本地 vLLM 等） |
| `VISUAL_CAPTCHA_VISION_API_KEY` / `FASTMOSS_VISION_API_KEY` / `OPENAI_API_KEY` | — | OpenAI 兼容端点 API Key |
| `GEMINI_API_KEY` / `GOOGLE_API_KEY` | — | Gemini REST API Key |
| `VISUAL_CAPTCHA_VISION_MODEL` / `FASTMOSS_VISION_MODEL` | 各后端默认 | 模型覆盖 |
| `VISUAL_CAPTCHA_VISION_CMD` / `FASTMOSS_VISION_CMD` | — | 自定义命令逃生舱（`{image}` `{prompt}` 占位符） |
| `FASTMOSS_HEADLESS` | （有头） | 默认有头模式（headless Chromium 会被 EdgeOne 拦截） |
| `FASTMOSS_BROWSER_CHANNEL` | `chrome` | playwright 浏览器 channel |
| `FASTMOSS_BROWSER_EXECUTABLE` | — | 直接指定浏览器可执行文件 |
| `VISUAL_CAPTCHA_DEBUG_DIR` / `FASTMOSS_DEBUG_DIR` | `$TMPDIR/visual-captcha-debug` | 自动模式验证码截图留存目录 |

## 接入新网站验证码

1. 如果是新题型（如极验/滑块）：在 `packages/visual-captcha/adapters/` 下新增实现 `ChallengeAdapter` 接口的适配器并注册到 `ADAPTER_REGISTRY`。
2. 如果是新站点：实现 `SiteSessionHandler`（只需 `status` / `ensure` / `openForInteractiveSolve`），注册进 `VisualCaptchaMcpServer({ sites: [...] })` 即可复用全套 MCP 交互与自动求解流程。
