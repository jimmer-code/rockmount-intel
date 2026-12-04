import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { FX_IMPLIED_USD_CNY_MAX, FX_IMPLIED_USD_CNY_MIN } from './fx-cross.ts';
import {
  PUBLIC_DATA_FILES,
  PUBLIC_SCHEMA_VERSION,
  type BriefingEvidencePack,
  type DailyBriefingSnapshot,
  type PublicSnapshotBundle,
} from './contract.ts';

export interface GateViolation {
  code: string;
  message: string;
  detail?: string;
}

export interface FactGateResult {
  ok: boolean;
  violations: GateViolation[];
}

export interface SafetyScanResult {
  ok: boolean;
  violations: GateViolation[];
}

export interface PublicBundleValidationResult {
  ok: boolean;
  violations: GateViolation[];
  geoMunicipalitiesGzipBytes: number;
}

interface NumericClaim {
  literal: string;
  value: number;
  scale: number;
  decimals: number;
  suffix: string;
  index: number;
}

const DATE_OR_IDENTIFIER_PATTERNS = [
  /\b\d{4}-\d{2}(?:-\d{2})?\b/g,
  /\b\d{2}\/\d{2}\/\d{4}\b/g,
  /\b\d{4}年\d{1,2}月(?:\d{1,2}日)?\b/g,
  /\b\d{4}年\b/g,
  /\b\d{1,2}月\d{1,2}日\b/g,
  /\b(?:NCM|IBGE|CEP)\s*[:：]?\s*\d{4,8}\b/giu,
  /\bF\d{2,}\b/g,
];

const NUMERIC_RE = /(?<![A-Za-z0-9_])([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:[.,]\d+)?)(\s*(?:%|％|百万|万|千|亿|millions?|mil|mi|bn|bi|k|BRL|USD|RMB|reais|雷亚尔|美元|元|倍|x))?/giu;

function maskPatterns(text: string): string {
  let out = text;
  for (const pattern of DATE_OR_IDENTIFIER_PATTERNS) {
    out = out.replace(pattern, match => ' '.repeat(match.length));
  }
  return out;
}

function parseNumericLiteral(raw: string): { value: number; decimals: number } | null {
  let text = raw.trim().replace(/^\+/, '');
  if (!text) return null;
  const groupedThousands = /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text);
  let decimals = 0;
  if (groupedThousands) {
    const dotIndex = text.lastIndexOf('.');
    if (dotIndex >= 0) decimals = text.length - dotIndex - 1;
    text = text.replaceAll(',', '');
  } else if (text.includes(',')) {
    const commaIndex = text.lastIndexOf(',');
    decimals = text.length - commaIndex - 1;
    text = text.replace('.', '').replace(',', '.');
  } else {
    const dotIndex = text.lastIndexOf('.');
    if (dotIndex >= 0) decimals = text.length - dotIndex - 1;
  }
  const value = Number(text);
  return Number.isFinite(value) ? { value, decimals } : null;
}

function scaleForSuffix(rawSuffix: string): number {
  const suffix = rawSuffix.trim().toLowerCase().replaceAll(' ', '');
  if (suffix === '万') return 10_000;
  if (suffix === '千' || suffix === 'mil' || suffix === 'k') return 1_000;
  if (suffix === '百万' || suffix === 'million' || suffix === 'millions' || suffix === 'mi') return 1_000_000;
  if (suffix === '亿') return 100_000_000;
  if (suffix === 'bn' || suffix === 'bi') return 1_000_000_000;
  return 1;
}

function extractNumericClaims(text: string): NumericClaim[] {
  const masked = maskPatterns(text);
  const claims: NumericClaim[] = [];
  for (const match of masked.matchAll(NUMERIC_RE)) {
    const literal = match[1];
    const suffix = match[2] ?? '';
    if (!literal) continue;
    const parsed = parseNumericLiteral(literal);
    if (!parsed) continue;
    claims.push({
      literal,
      value: parsed.value,
      scale: scaleForSuffix(suffix),
      decimals: parsed.decimals,
      suffix: suffix.trim(),
      index: match.index ?? 0,
    });
  }
  return claims;
}

function numericClaimIsGrounded(claim: NumericClaim, values: readonly number[]): boolean {
  const scaled = claim.value * claim.scale;
  const tolerance = 0.5 * 10 ** -claim.decimals * claim.scale + 1e-9;
  return values.some(value => Math.abs(value - scaled) <= tolerance);
}

function briefingTextParts(briefing: DailyBriefingSnapshot): string[] {
  return [
    briefing.headline,
    briefing.executiveSummary,
    ...briefing.riskNotes,
    ...briefing.insights.flatMap(insight => [insight.title, insight.summary, insight.implication]),
  ];
}

function snippet(text: string, index: number): string {
  const start = Math.max(0, index - 32);
  const end = Math.min(text.length, index + 48);
  return text.slice(start, end).replaceAll('\n', ' ');
}

export function verifyBriefingFacts(briefing: DailyBriefingSnapshot, evidencePack: BriefingEvidencePack): FactGateResult {
  const violations: GateViolation[] = [];
  const evidenceIds = new Set(evidencePack.facts.map(fact => fact.factId));
  const evidenceValues = evidencePack.facts.map(fact => fact.value);

  for (const insight of briefing.insights) {
    for (const factId of insight.factIds) {
      if (!evidenceIds.has(factId)) {
        violations.push({
          code: 'unknown_fact_id',
          message: `insight ${insight.id} cites missing fact ${factId}`,
          detail: factId,
        });
      }
    }
  }

  for (const text of briefingTextParts(briefing)) {
    for (const factId of text.match(/\bF\d{2,}\b/g) ?? []) {
      if (!evidenceIds.has(factId)) {
        violations.push({
          code: 'unknown_fact_id',
          message: `briefing text cites missing fact ${factId}`,
          detail: factId,
        });
      }
    }
    for (const claim of extractNumericClaims(text)) {
      if (!numericClaimIsGrounded(claim, evidenceValues)) {
        violations.push({
          code: 'ungrounded_number',
          message: `numeric claim ${claim.literal}${claim.suffix} is not grounded in the evidence pack`,
          detail: snippet(text, claim.index),
        });
      }
    }
  }

  return { ok: violations.length === 0, violations };
}

function pushContainsViolation(
  violations: GateViolation[],
  serialized: string,
  needle: string,
  code: string,
  message: string,
): void {
  if (serialized.includes(needle)) violations.push({ code, message, detail: needle });
}

export function scanPublicSafety(serializedJson: string, extraForbiddenTerms: readonly string[] = []): SafetyScanResult {
  const violations: GateViolation[] = [];
  for (const marker of ['"private_overlay"', '"buyer_message"', '"recipient_name"', '"full_address"']) {
    pushContainsViolation(violations, serializedJson, marker, 'private_overlay_marker', `payload contains forbidden private marker ${marker}`);
  }

  const cpf = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/.exec(serializedJson);
  if (cpf) violations.push({ code: 'cpf_detected', message: 'payload contains a Brazilian CPF pattern', detail: cpf[0] });

  const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(serializedJson);
  if (email) violations.push({ code: 'email_detected', message: 'payload contains an email address', detail: email[0] });

  for (const token of ['fd_tk=', 'Bearer ', 'sk-', 'ghp_', 'xoxb-', 'AIza']) {
    pushContainsViolation(violations, serializedJson, token, 'secret_token_detected', `payload contains forbidden token marker ${token}`);
  }
  for (const token of ['/Users/', '/home/', '/opt/rockmount', '~/.rockmount']) {
    pushContainsViolation(violations, serializedJson, token, 'local_path_detected', `payload contains local machine path ${token}`);
  }
  for (const rawTerm of extraForbiddenTerms) {
    const term = rawTerm.trim();
    if (term) pushContainsViolation(violations, serializedJson, term, 'forbidden_term_detected', `payload contains forbidden term ${term}`);
  }
  return { ok: violations.length === 0, violations };
}

function serializedBundleFiles(bundle: PublicSnapshotBundle): Record<string, string> {
  return {
    [PUBLIC_DATA_FILES.manifest]: JSON.stringify(bundle.manifest),
    [PUBLIC_DATA_FILES.briefing]: JSON.stringify(bundle.briefing),
    [PUBLIC_DATA_FILES.macro]: JSON.stringify(bundle.macro),
    [PUBLIC_DATA_FILES.factors]: JSON.stringify(bundle.factors),
    [PUBLIC_DATA_FILES.catalog]: JSON.stringify(bundle.catalog),
    [PUBLIC_DATA_FILES.reference]: JSON.stringify(bundle.reference),
    [PUBLIC_DATA_FILES.geoStates]: JSON.stringify(bundle.geoStates),
    [PUBLIC_DATA_FILES.geoMunicipalities]: JSON.stringify(bundle.geoMunicipalities),
    [PUBLIC_DATA_FILES.health]: JSON.stringify(bundle.health),
    [`data/editions/${bundle.edition.editionDate}.json`]: JSON.stringify(bundle.edition),
    'llms.txt': bundle.llmsTxt,
  };
}

function checkCommonPublicShape(
  violations: GateViolation[],
  name: string,
  value: { schemaVersion?: unknown; scope?: unknown; market?: unknown; editionDate?: unknown; generatedAt?: unknown },
  requireGeneratedAt = true,
): void {
  if (value.schemaVersion !== PUBLIC_SCHEMA_VERSION) {
    violations.push({ code: 'schema_version_mismatch', message: `${name} schemaVersion is not ${PUBLIC_SCHEMA_VERSION}` });
  }
  if (value.scope !== 'public') violations.push({ code: 'scope_mismatch', message: `${name} scope is not public` });
  if (typeof value.market !== 'string' || !value.market) violations.push({ code: 'market_missing', message: `${name} market is missing` });
  if (typeof value.editionDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.editionDate)) {
    violations.push({ code: 'edition_date_invalid', message: `${name} editionDate is invalid` });
  }
  if (requireGeneratedAt && (typeof value.generatedAt !== 'string' || !value.generatedAt)) {
    violations.push({ code: 'generated_at_missing', message: `${name} generatedAt is missing` });
  }
}

export function validatePublicBundle(
  bundle: PublicSnapshotBundle,
  opts: { extraForbiddenTerms?: readonly string[] } = {},
): PublicBundleValidationResult {
  const violations: GateViolation[] = [];
  const namedSnapshots: Array<[string, { schemaVersion?: unknown; scope?: unknown; market?: unknown; editionDate?: unknown; generatedAt?: unknown }]> = [
    ['manifest', bundle.manifest],
    ['briefing', bundle.briefing],
    ['macro', bundle.macro],
    ['factors', bundle.factors],
    ['catalog', bundle.catalog],
    ['reference', bundle.reference],
    ['geoStates', bundle.geoStates],
    ['geoMunicipalities', bundle.geoMunicipalities],
    ['health', bundle.health],
    ['edition', bundle.edition],
  ];
  for (const [name, snapshot] of namedSnapshots) checkCommonPublicShape(violations, name, snapshot, name !== 'geoMunicipalities');

  const macroLatest = bundle.macro.latest;
  if (macroLatest.cnyBrlStatus === 'invalid') {
    violations.push({
      code: 'fx_cross_rate_invalid',
      message: 'macro.latest.cnyBrlEstimate failed cross-rate sanity validation',
      detail: macroLatest.cnyBrlWarning ?? undefined,
    });
  }
  if (macroLatest.cnyBrlEstimate !== null && (!Number.isFinite(macroLatest.cnyBrlEstimate) || macroLatest.cnyBrlEstimate <= 0)) {
    violations.push({
      code: 'fx_cross_rate_implausible',
      message: 'macro.latest.cnyBrlEstimate must be positive when present',
      detail: String(macroLatest.cnyBrlEstimate),
    });
  }
  if (macroLatest.usdBrl !== null && macroLatest.cnyBrlEstimate !== null && macroLatest.cnyBrlEstimate > 0) {
    const impliedUsdCny = macroLatest.usdBrl / macroLatest.cnyBrlEstimate;
    if (!Number.isFinite(impliedUsdCny) || impliedUsdCny < FX_IMPLIED_USD_CNY_MIN || impliedUsdCny > FX_IMPLIED_USD_CNY_MAX) {
      violations.push({
        code: 'fx_cross_rate_implausible',
        message: 'USD/BRL and CNY/BRL implied USD/CNY is outside plausible bounds [5.0, 9.5]',
        detail: String(impliedUsdCny),
      });
    }
    if (macroLatest.impliedUsdCny !== null && macroLatest.impliedUsdCny !== undefined) {
      const storedImpliedUsdCny = macroLatest.impliedUsdCny;
      if (!Number.isFinite(storedImpliedUsdCny) || Math.abs(impliedUsdCny - storedImpliedUsdCny) > 0.05) {
        violations.push({
          code: 'fx_cross_rate_mismatch',
          message: 'macro.latest.impliedUsdCny does not match USD/BRL divided by CNY/BRL',
          detail: `computed=${impliedUsdCny} stored=${storedImpliedUsdCny}`,
        });
      }
    }
  }

  const expectedStateCodes = new Set(['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO']);
  if (!Array.isArray(bundle.geoStates.states) || bundle.geoStates.states.length !== 27) {
    violations.push({ code: 'state_count_mismatch', message: 'geo-states.json must contain exactly 27 Brazilian states/UFs' });
  } else {
    const actualStateCodes = bundle.geoStates.states.map(state => state.stateCode);
    if (new Set(actualStateCodes).size !== 27) {
      violations.push({ code: 'state_count_mismatch', message: 'geo-states.json contains duplicate state codes' });
    }
    const missingStates = [...expectedStateCodes].filter(code => !actualStateCodes.includes(code));
    const unexpectedStates = actualStateCodes.filter(code => !expectedStateCodes.has(code));
    if (missingStates.length || unexpectedStates.length) {
      violations.push({
        code: 'state_code_mismatch',
        message: 'geo-states.json must use the exact 27 Brazilian UF codes',
        detail: `missing=${missingStates.join(',') || '-'} unexpected=${unexpectedStates.join(',') || '-'}`,
      });
    }
  }

  if (!Array.isArray(bundle.reference.stateFreight) || bundle.reference.stateFreight.length !== 27) {
    violations.push({ code: 'reference_state_count_mismatch', message: 'reference.json stateFreight must contain exactly 27 Brazilian states/UFs' });
  } else {
    const referenceStateCodes = bundle.reference.stateFreight.map(state => state.stateCode);
    const missingReferenceStates = [...expectedStateCodes].filter(code => !referenceStateCodes.includes(code));
    const unexpectedReferenceStates = referenceStateCodes.filter(code => !expectedStateCodes.has(code));
    if (new Set(referenceStateCodes).size !== 27 || missingReferenceStates.length || unexpectedReferenceStates.length) {
      violations.push({
        code: 'reference_state_code_mismatch',
        message: 'reference.json stateFreight must use the exact 27 Brazilian UF codes',
        detail: `missing=${missingReferenceStates.join(',') || '-'} unexpected=${unexpectedReferenceStates.join(',') || '-'}`,
      });
    }
  }
  if (!Array.isArray(bundle.reference.retailCalendar) || bundle.reference.retailCalendar.length < 8) {
    violations.push({ code: 'reference_calendar_incomplete', message: 'reference.json retailCalendar must contain the core Brazilian retail dates' });
  }

  const geoMunicipalitiesGzipBytes = gzipSync(JSON.stringify(bundle.geoMunicipalities)).byteLength;
  if (geoMunicipalitiesGzipBytes >= 250 * 1024) {
    violations.push({
      code: 'geo_municipalities_too_large',
      message: 'geo-municipalities.json gzip must be below 250 KB',
      detail: String(geoMunicipalitiesGzipBytes),
    });
  }

  if (bundle.briefing.factGatePassed !== true) {
    violations.push({ code: 'fact_gate_not_passed', message: 'briefing.factGatePassed must be true' });
  }

  const expectedManifestPaths = [
    PUBLIC_DATA_FILES.briefing,
    PUBLIC_DATA_FILES.macro,
    PUBLIC_DATA_FILES.factors,
    PUBLIC_DATA_FILES.catalog,
    PUBLIC_DATA_FILES.reference,
    PUBLIC_DATA_FILES.geoStates,
    PUBLIC_DATA_FILES.geoMunicipalities,
    PUBLIC_DATA_FILES.health,
    `data/editions/${bundle.edition.editionDate}.json`,
    'llms.txt',
  ];
  for (const path of expectedManifestPaths) {
    const entry = bundle.manifest.files[path];
    if (!entry) {
      violations.push({ code: 'manifest_file_missing', message: `manifest.files is missing ${path}`, detail: path });
    } else {
      if (!/^[a-f0-9]{64}$/.test(entry.sha256)) {
        violations.push({ code: 'manifest_checksum_invalid', message: `manifest checksum for ${path} is invalid`, detail: path });
      }
      if (!Number.isInteger(entry.bytes) || entry.bytes <= 0) {
        violations.push({ code: 'manifest_bytes_invalid', message: `manifest byte count for ${path} is invalid`, detail: path });
      }
    }
  }

  const files = serializedBundleFiles(bundle);
  for (const path of expectedManifestPaths) {
    const entry = bundle.manifest.files[path];
    const serialized = files[path];
    if (!entry || serialized === undefined) continue;
    const actualSha256 = createHash('sha256').update(serialized, 'utf8').digest('hex');
    const actualBytes = Buffer.byteLength(serialized, 'utf8');
    if (entry.sha256 !== actualSha256) {
      violations.push({ code: 'manifest_checksum_mismatch', message: `manifest checksum for ${path} does not match the bundle payload`, detail: path });
    }
    if (entry.bytes !== actualBytes) {
      violations.push({ code: 'manifest_bytes_mismatch', message: `manifest byte count for ${path} does not match the bundle payload`, detail: path });
    }
  }
  for (const [path, serialized] of Object.entries(files)) {
    const scan = scanPublicSafety(serialized, opts.extraForbiddenTerms ?? []);
    for (const violation of scan.violations) {
      violations.push({ ...violation, detail: `${path}${violation.detail ? `: ${violation.detail}` : ''}` });
    }
  }

  return { ok: violations.length === 0, violations, geoMunicipalitiesGzipBytes };
}
