// Site-agnostic visual captcha toolkit: adapters, unattended vision backends,
// interactive session store, and zero-dependency MCP stdio server.
export type {
  ApplyOutcome,
  CaptchaPoint,
  CapturedChallenge,
  CaptureOutcome,
  ChallengeAdapter,
  ChallengeClip,
  SiteOpenContext,
  SiteOpenOutcome,
  SiteSessionHandler,
  SolveResult,
  VisionBackend,
} from './types.ts';

export {
  buildTencentIconPrompt,
  getChallengeAdapter,
  listChallengeAdapters,
  TENCENT_FAILED_TEXT_RE,
  TENCENT_ICON_SELECTOR,
  TENCENT_SUCCEEDED_TEXT_RE,
  tencentIconClickAdapter,
} from './adapters/tencent-icon.ts';

export {
  ChainVision,
  createVisionBackend,
  detectVisionBackends,
  getSharedVisionBackend,
  parsePointsJson,
  resetSharedVisionBackend,
} from './vision.ts';

export { solveChallenge } from './solver.ts';
export { ChallengeSessionStore } from './session-store.ts';
export { VisualCaptchaMcpServer, serveVisualCaptchaMcpStdio } from './mcp-server.ts';
