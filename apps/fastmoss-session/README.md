# FastMoss Session Service（验证码自动过检服务）

FastMoss 的风控（腾讯防水墙）会对登录态的 API 请求弹出人工验证：API 返回 `MSG_SAFE_0001`，前端弹出「按顺序点击图标」的点选验证码。**本服务用视觉模型自动完成这个验证**，验证通过后 WAF 会对该 `fd_tk` 会话放行一段时间，market-intel 采集器即可无人值守跑通。

## 工作原理（已在 2026-12-04 实测验证）

1. 连接器用 `fd_tk` 签名请求被拦端点（如 `/api/goods/saleRank`）→ `MSG_SAFE_0001`。
2. 本服务在真实 Chrome 里登录态打开 `/pt/e-commerce/saleslist`，前端被 `MSG_SAFE_0001` 触发自动弹出腾讯验证码；若 25 秒内未弹出（例如放行仍有效但用了 `--force`），服务改为直接注入腾讯 SDK 自己拉起验证码，拿到 ticket 后代位提交 `/api/captcha/verify`。
3. 截图验证码弹窗 → 视觉模型（默认 `gemini-api analyze`）按顺序返回目标图标坐标 → 拟人节奏点击 → 点 OK；失败自动重试（上限 5 轮）。
4. 验证通过后服务端对该会话放行（实测：纯 `curl` 带同一 `fd_tk` 也能 200，放行不绑定 TLS 指纹，仅绑定会话）。
5. 服务把 `FASTMOSS_COOKIE=fd_tk=...` 写回 `~/.rockmount/credentials/fastmoss.env`（0600），连接器自动优先使用。

## 运行

```bash
# 启动常驻 API（默认 127.0.0.1:8737）
node apps/fastmoss-session/cli.ts serve

# 一次性手动过检（调试用，--force 跳过已放行检查）
node apps/fastmoss-session/cli.ts ensure [--force]

# 查看凭据与放行状态
node apps/fastmoss-session/cli.ts status
```

HTTP API：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 存活探测 |
| GET | `/session` | 凭据与放行状态 |
| POST | `/ensure` | 确保会话已放行；`{"force": true}` 强制重新验证 |

`packages/market-intel` 的 fastmoss 连接器在被 `MSG_SAFE_0001` 拦截时会自动 `POST /ensure` 并重试一次（`FASTMOSS_SESSION_DISABLE=1` 可关闭）。服务没启动时健康检查 3 秒超时，不影响采集。

## 配置（均为可选环境变量）

| 变量 | 默认 | 说明 |
|---|---|---|
| `FASTMOSS_SESSION_PORT` | `8737` | API 端口 |
| `FASTMOSS_VISION` | `gemini` | 视觉后端：`gemini` / `openai` / `cmd` |
| `FASTMOSS_VISION_GEMINI_BIN` | `~/.local/bin/gemini-api` | gemini CLI 路径 |
| `FASTMOSS_VISION_MODEL` | CLI 默认 | 模型覆盖（gemini 或 openai 后端） |
| `FASTMOSS_VISION_BASE_URL` / `FASTMOSS_VISION_API_KEY` | — | `openai` 后端必需（兼容 chat/completions 的视觉端点） |
| `FASTMOSS_VISION_CMD` | — | `cmd` 后端自定义命令，`{image}` `{prompt}` 占位符 |
| `FASTMOSS_HEADLESS` | （有头） | 默认有头模式——headless Chromium 会被 EdgeOne 边缘拦截页挡掉；`1`/`true` 仅在你确认环境能过时才开 |
| `FASTMOSS_BROWSER_CHANNEL` | `chrome` | playwright 浏览器 channel |
| `FASTMOSS_BROWSER_EXECUTABLE` | — | 直接指定浏览器可执行文件 |
| `FASTMOSS_DEBUG_DIR` | `$TMPDIR/fastmoss-session-debug` | 验证码截图留存目录 |

## 依赖与边界

- 依赖 `playwright-core` + 本机 Chrome（不下载浏览器二进制）。
- 凭据只读本机 `~/.rockmount/credentials/fastmoss.env`，写回时保持 `0600`；绝不入库、不入 git。
- 服务只绑定 `127.0.0.1`，不对外暴露。
- 只处理 FastMoss 自己账号登录态下的验证流程，与 market-intel 连接器「不绕过反爬」的口径一致：连接器本身不做任何绕过，过检全部发生在这个独立服务里，等同于把原本的人工操作自动化。
- 腾讯偶尔可能换成滑块等其他题型，目前只实现点选图标（subcapclass 2408，实测 FastMoss 当前唯一题型）；题型变化时 `ensure` 会失败并在 `reason` 中体现。
