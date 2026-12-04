// Reclame Aqui public reputation + complaint-theme connector.
// Uses the public site JSON APIs behind reclameaqui.com.br. When Cloudflare or another WAF
// challenges the request, detectBlock() reports it and the run stops as `blocked`; no CAPTCHA,
// Turnstile or auth wall is ever solved or bypassed.
//
// Privacy: complaint bodies and consumer objects are never read. Only complaint titles (scrubbed
// of e-mail / CPF / phone patterns), status and category/theme are retained.
import { detectBlock } from '../http.ts';
import {
  type ConnectorContext,
  type ConnectorOutput,
  type MarketConnector,
  type MarketItemInput,
  type MarketSignalInput,
} from '../types.ts';

const COMPANY_ENDPOINT = 'https://iosite.reclameaqui.com.br/raichu-io-site-v1/company/shortname';
const COMPLAINTS_ENDPOINT = 'https://iosearch.reclameaqui.com.br/raichu-io-site-search-v1/query/companyComplains';

const BRAND_TARGETS: ReadonlyArray<{ slug: string; category: string }> = [
  { slug: 'shopee', category: 'ecommerce' },
  { slug: 'shein', category: 'ecommerce' },
  { slug: 'correios', category: 'logistics' },
  { slug: 'wepink', category: 'beauty' },
  { slug: 'principia', category: 'beauty' },
];

const MAX_TITLE_LEN = 240;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function pickString(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}

function pickNumber(obj: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim()) {
      const n = Number(v.replace(',', '.'));
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

const PII_RULES: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  { pattern: /[\w.+-]+@[\w-]+\.[\w.-]+/g, replacement: '[email]' },
  { pattern: /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, replacement: '[cpf]' },
  { pattern: /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g, replacement: '[cnpj]' },
  { pattern: /\b(?:\+?55\s*)?\(?\d{2}\)?\s*9?\d{4}[-\s]?\d{4}\b/g, replacement: '[phone]' },
];

export function scrubPii(raw: string): string {
  let out = raw.replace(/\s+/g, ' ').trim();
  for (const rule of PII_RULES) out = out.replace(rule.pattern, rule.replacement);
  return out.slice(0, MAX_TITLE_LEN);
}

function isoDate(raw: string | null): string | null {
  if (!raw) return null;
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(raw);
  if (iso) return iso[1] ?? null;
  const br = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(raw);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  return null;
}

function themeOf(complaint: Record<string, unknown>): string | null {
  const direct = pickString(complaint, ['category', 'problemType', 'problem', 'subCategory']);
  if (direct) return direct;
  const tags = asArray(complaint['tags']);
  for (const tag of tags) {
    if (typeof tag === 'string' && tag.trim()) return tag.trim();
    const rec = asRecord(tag);
    const label = rec ? pickString(rec, ['name', 'label', 'title']) : null;
    if (label) return label;
  }
  return null;
}

function extractComplaints(json: unknown): { rows: Record<string, unknown>[]; total: number | null } {
  const roots: Record<string, unknown>[] = [];
  const top = asRecord(json);
  if (top) {
    roots.push(top);
    const data = asRecord(top['data']);
    if (data) roots.push(data);
  }
  for (const root of roots) {
    for (const key of ['complainList', 'complaints', 'items', 'results']) {
      const value = root[key];
      const list = Array.isArray(value)
        ? value
        : (asRecord(value) ? asArray((asRecord(value) as Record<string, unknown>)['items']) : []);
      if (list.length) {
        const container = asRecord(value);
        const total = container
          ? pickNumber(container, ['totalCount', 'total', 'count'])
          : pickNumber(root, ['totalCount', 'total']);
        return {
          rows: list.map(asRecord).filter((r): r is Record<string, unknown> => r !== null),
          total,
        };
      }
    }
  }
  return { rows: [], total: pickNumber(top ?? {}, ['totalCount', 'total']) };
}

function reputationItem(
  slug: string,
  category: string,
  company: Record<string, unknown>,
  rank: number,
): MarketItemInput | null {
  const rep = asRecord(company['reputation']) ?? company;
  const complains = asRecord(company['complains']) ?? asRecord(company['complaints']) ?? {};
  const name = pickString(company, ['name', 'companyName', 'fantasyName']) ?? slug;
  const grade =
    pickString(rep, ['grade', 'reputationGrade', 'status', 'raStatus']) ??
    pickString(company, ['grade', 'reputationGrade', 'status']);
  const score =
    pickNumber(rep, ['score', 'reputationScore', 'finalScore', 'reputationIndex']) ??
    pickNumber(company, ['score', 'reputationScore', 'finalScore', 'reputationIndex']);
  const total =
    pickNumber(complains, ['total', 'totalCount', 'count', 'complained']) ??
    pickNumber(company, ['complained', 'complainsCount', 'totalComplains']);

  if (!name && grade === null && score === null) return null;

  return {
    source: 'reclame_aqui',
    itemType: 'brand_reputation',
    externalId: slug,
    title: `${name} — reputação Reclame Aqui`,
    category,
    brand: name,
    url: `https://www.reclameaqui.com.br/empresa/${slug}/`,
    rank,
    metricValue: score,
    metricUnit: score === null ? null : 'RA_score_0_10',
    statusLabel: grade,
    extra: {
      shortname: slug,
      grade,
      score,
      reputationIndex: pickNumber(rep, ['reputationIndex', 'index']),
      complaintTotal: total,
      answered: pickNumber(complains, ['answered', 'answeredCount', 'totalAnswered']),
      solved: pickNumber(complains, ['solved', 'solvedCount', 'totalSolved']),
      notAnswered: pickNumber(complains, ['notAnswered', 'noAnswer', 'unanswered']),
      returned: pickNumber(complains, ['returned', 'returnedCount']),
      segment: pickString(company, ['segment', 'sector', 'businessArea']),
    },
  };
}

export const reclameAquiConnector: MarketConnector = {
  id: 'reclame_aqui',
  label: 'Reclame Aqui',
  tier: 'sentiment',
  defaultEnabled: true,
  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    const items: MarketItemInput[] = [];
    const signals: MarketSignalInput[] = [];
    const themes = new Map<string, { brand: string; category: string; count: number; url: string }>();
    let companiesOk = 0;
    let complaintsOk = 0;
    let complaintsBlocked = false;
    let lastStatus: number | undefined;
    let rank = 0;

    for (const target of BRAND_TARGETS) {
      const slug = encodeURIComponent(target.slug);
      const companyUrl = `${COMPANY_ENDPOINT}/${slug}`;
      const companyRes = await ctx.http.getJson<unknown>(companyUrl, {
        headers: {
          accept: 'application/json',
          origin: 'https://www.reclameaqui.com.br',
          referer: 'https://www.reclameaqui.com.br/',
        },
      });
      lastStatus = companyRes.status;
      const companyBlock = detectBlock(companyRes.status, companyRes.text, companyRes.headers);
      if (companyBlock.blocked) {
        return {
          status: 'blocked',
          reason: companyBlock.reason ?? 'reclame_aqui_blocked',
          httpStatus: companyRes.status,
          meta: { brand: target.slug, endpoint: 'company' },
        };
      }
      const companyJson = asRecord(companyRes.data) ?? asRecord(asRecord(companyRes.data)?.['data']);
      if (!companyRes.ok || !companyJson) continue;
      const company = asRecord(companyJson['data']) ?? companyJson;
      companiesOk++;
      rank++;
      const repItem = reputationItem(target.slug, target.category, company, rank);
      if (repItem) items.push(repItem);

      const complaintsUrl =
        `${COMPLAINTS_ENDPOINT}/10/${slug}?page=1&limit=${Math.max(1, Math.min(ctx.limit, 10))}`;
      const complaintsRes = await ctx.http.getJson<unknown>(complaintsUrl, {
        headers: {
          accept: 'application/json',
          origin: 'https://www.reclameaqui.com.br',
          referer: `https://www.reclameaqui.com.br/empresa/${slug}/`,
        },
      });
      lastStatus = complaintsRes.status;
      const complaintsBlock = detectBlock(complaintsRes.status, complaintsRes.text, complaintsRes.headers);
      if (complaintsBlock.blocked) {
        complaintsBlocked = true;
        break;
      }
      if (!complaintsRes.ok || complaintsRes.data === null) continue;
      const extracted = extractComplaints(complaintsRes.data);
      if (!extracted.rows.length) continue;
      complaintsOk++;

      let complaintRank = 0;
      const brandName = pickString(company, ['name', 'companyName', 'fantasyName']) ?? target.slug;
      for (const row of extracted.rows) {
        const id = pickString(row, ['id', 'complainId', 'legacyId', 'code']);
        if (!id) continue;
        const rawTheme = themeOf(row);
        const theme = rawTheme ? scrubPii(rawTheme) : null;
        // Free-text complaint titles frequently contain the buyer's name, e-mail or CPF.
        // They are never stored; the item title is derived from the controlled theme only.
        const title = scrubPii(`${brandName}: ${theme ?? 'reclamação recente'}`);
        if (!title) continue;
        complaintRank++;
        if (items.length >= ctx.limit) break;
        items.push({
          source: 'reclame_aqui',
          itemType: 'complaint',
          externalId: `${target.slug}:${id}`,
          title,
          category: theme ?? target.category,
          brand: brandName,
          url: `https://www.reclameaqui.com.br/empresa/${slug}/`,
          rank: complaintRank,
          statusLabel: pickString(row, ['status', 'state', 'situation']),
          publishedAt: isoDate(pickString(row, ['creationDate', 'createdAt', 'date', 'publishedAt'])),
          extra: {
            brand: target.slug,
            theme,
            complaintTotal: extracted.total,
          },
        });
        if (theme) {
          const key = `${target.slug}:${theme}`;
          const prev = themes.get(key);
          themes.set(key, {
            brand: target.slug,
            category: target.category,
            count: (prev?.count ?? 0) + 1,
            url: `https://www.reclameaqui.com.br/empresa/${slug}/`,
          });
        }
        if (complaintRank >= Math.min(ctx.limit, 10)) break;
      }
      if (items.length >= ctx.limit) break;
    }

    for (const [key, info] of themes) {
      signals.push({
        source: 'reclame_aqui',
        signalType: 'complaint_theme',
        signalKey: key,
        title: `${info.brand}: ${key.slice(info.brand.length + 1)}`,
        category: info.category,
        score: info.count,
        volume: info.count,
        url: info.url,
        summary: `${info.count} reclamação(ões) recentes classificadas neste tema`,
        extra: { brand: info.brand, theme: key.slice(info.brand.length + 1) },
      });
    }

    if (items.length === 0 && signals.length === 0) {
      return {
        status: companiesOk === 0 ? 'partial' : 'ok',
        reason: companiesOk === 0 ? 'reclame_aqui_no_company_data' : undefined,
        httpStatus: lastStatus,
        meta: { brandsQueried: BRAND_TARGETS.length, companiesOk, complaintsOk },
      };
    }

    return {
      status: companiesOk === 0 ? 'partial' : complaintsBlocked ? 'partial' : 'ok',
      reason:
        companiesOk === 0
          ? 'reclame_aqui_partial_company_data'
          : complaintsBlocked
            ? 'reclame_aqui_complaints_blocked'
            : undefined,
      httpStatus: lastStatus,
      items,
      signals,
      meta: {
        brandsQueried: BRAND_TARGETS.length,
        companiesOk,
        complaintsOk,
        complaintsBlocked,
        brands: BRAND_TARGETS.map(b => b.slug),
        themes: signals.length,
      },
    };
  },
};
