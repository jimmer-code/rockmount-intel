// ANVISA cosmetics registration connector.
// The interactive consulting API (consultas.anvisa.gov.br/api/...) sits behind a Cloudflare
// block from this network, so this connector reads the official open-data CSV published at
// dados.anvisa.gov.br instead. That CSV is ~230 MB and ISO-8859-1, so we request only the first
// 512 KB with an HTTP Range header (newest rows are written first, ordered by DT_ATUALIZACAO) and
// parse complete lines only. This is a recent-window sample, not a full-file scan, and the run
// meta records that explicitly.
//
// Privacy: product and company names only. The company CNPJ column is deliberately dropped.
import { detectBlock } from '../http.ts';
import {
  normalizeName,
  type ConnectorContext,
  type ConnectorOutput,
  type MarketConnector,
  type MarketItemInput,
} from '../types.ts';

const DATASET_URL =
  'https://dados.anvisa.gov.br/dados/CONSULTAS/PRODUTOS/TA_CONSULTA_COSMETICOS.CSV';
const RANGE_BYTES = 524_288;

const COLUMNS = {
  process: 'NU_PROCESSO',
  product: 'NO_PRODUTO',
  cnpj: 'NU_CNPJ_EMPRESA',
  company: 'NO_RAZAO_SOCIAL_EMPRESA',
  expiresAt: 'DT_VENCIMENTO',
  productStatus: 'ST_SITUACAO_PRODUTO',
  registration: 'NU_REGISTRO',
  petitionType: 'DS_TIPO_PETICAO',
  registered: 'ST_REGISTRADO',
  updatedAt: 'DT_ATUALIZACAO',
} as const;

function parseDelimitedLine(line: string, delimiter = ';'): string[] {
  const out: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (ch === delimiter && !quoted) {
      out.push(field);
      field = '';
    } else {
      field += ch;
    }
  }
  out.push(field);
  return out;
}

function decodeCsvResponse(res: { text: string }): string {
  const bytes = Reflect.get(res, 'bytes');
  if (bytes instanceof Uint8Array) return new TextDecoder('iso-8859-1').decode(bytes);
  return res.text;
}

// The dataset is ISO-8859-1. When the HTTP transport exposes raw bytes we decode them explicitly;
// otherwise fall back to the response text and strip replacement glyphs rather than storing noise.
function cleanText(raw: string | undefined): string {
  return (raw ?? '')
    .replace(/\uFFFD/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function complianceBarrier(petitionType: string | null, registered: boolean): 'grau_2_register' | 'grau_1_notify' {
  const normalized = normalizeName(petitionType ?? '');
  if (registered || normalized.includes('registro')) return 'grau_2_register';
  return 'grau_1_notify';
}

function isoDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const br = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(raw);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(raw);
  return iso ? (iso[1] ?? null) : null;
}

function keywordMatches(haystack: string, keyword: string): boolean {
  const needle = normalizeName(keyword);
  if (!needle) return false;
  if (haystack.includes(needle)) return true;
  // Multi-token keywords ("serum facial") also match when all tokens appear separately.
  const tokens = needle.split(' ').filter(t => t.length >= 4);
  return tokens.length > 1 && tokens.every(t => haystack.includes(t));
}

export const anvisaConnector: MarketConnector = {
  id: 'anvisa',
  label: 'ANVISA cosmetics registry',
  tier: 'official_api',
  defaultEnabled: true,
  async collect(ctx: ConnectorContext): Promise<ConnectorOutput> {
    const res = await ctx.http.request(DATASET_URL, {
      method: 'GET',
      headers: {
        range: `bytes=0-${RANGE_BYTES - 1}`,
        accept: 'text/csv,text/plain,*/*;q=0.5',
      },
      timeoutMs: 30_000,
      maxRetries: 1,
    });

    const block = detectBlock(res.status, res.text, res.headers);
    if (block.blocked) {
      return {
        status: 'blocked',
        reason: block.reason ?? 'anvisa_blocked',
        httpStatus: res.status,
        meta: { dataset: DATASET_URL, rangeBytes: RANGE_BYTES },
      };
    }
    if (!res.ok) {
      return {
        status: 'partial',
        reason: `anvisa_http_${res.status}`,
        httpStatus: res.status,
        meta: { dataset: DATASET_URL },
      };
    }

    const text = decodeCsvResponse(res);
    const lastNewline = text.lastIndexOf('\n');
    const completeText = lastNewline > 0 ? text.slice(0, lastNewline + 1) : text;
    const lines = completeText.split('\n').filter(line => line.trim().length > 0);
    const header = lines.shift();
    if (!header) {
      return {
        status: 'partial',
        reason: 'anvisa_empty_csv',
        httpStatus: res.status,
        meta: { dataset: DATASET_URL },
      };
    }

    const headerFields = parseDelimitedLine(header).map(h => h.trim());
    const index = new Map(headerFields.map((name, i) => [name, i]));
    const idx = (name: string): number => index.get(name) ?? -1;

    const iProcess = idx(COLUMNS.process);
    const iProduct = idx(COLUMNS.product);
    const iCompany = idx(COLUMNS.company);
    const iExpires = idx(COLUMNS.expiresAt);
    const iProductStatus = idx(COLUMNS.productStatus);
    const iRegistration = idx(COLUMNS.registration);
    const iPetition = idx(COLUMNS.petitionType);
    const iRegistered = idx(COLUMNS.registered);
    const iUpdated = idx(COLUMNS.updatedAt);

    if (iProduct < 0 || iRegistration < 0) {
      return {
        status: 'partial',
        reason: 'anvisa_unexpected_csv_schema',
        httpStatus: res.status,
        meta: { dataset: DATASET_URL, header: headerFields.slice(0, 12) },
      };
    }

    const items: MarketItemInput[] = [];
    let rowsScanned = 0;
    let rowsMatched = 0;

    for (const line of lines) {
      if (items.length >= ctx.limit) break;
      const fields = parseDelimitedLine(line);
      if (fields.length < 5) continue;
      rowsScanned++;

      const product = cleanText(fields[iProduct]);
      if (!product) continue;
      const rawCompany = iCompany >= 0 ? cleanText(fields[iCompany]) : '';
      // Strip 11-digit CPF tokens sometimes embedded in Brazilian MEI razão social strings.
      const company = rawCompany
        .replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, '')
        .replace(/\b\d{11}\b/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      const haystack = normalizeName(`${product} | ${company}`);
      const matched = ctx.keywords.some(keyword => keywordMatches(haystack, keyword));
      if (!matched) continue;
      rowsMatched++;

      const registration = iRegistration >= 0 ? cleanText(fields[iRegistration]) : '';
      const processNumber = iProcess >= 0 ? cleanText(fields[iProcess]) : '';
      const externalId = registration || processNumber;
      if (!externalId) continue;

      const registeredRaw = iRegistered >= 0 ? cleanText(fields[iRegistered]) : '';
      const productStatus = iProductStatus >= 0 ? cleanText(fields[iProductStatus]) : '';
      const expiresAt = iExpires >= 0 ? isoDate(fields[iExpires]) : null;
      const isExpired = expiresAt !== null && expiresAt < ctx.snapshotDate;
      const registered = registeredRaw === '1';
      const petitionType = iPetition >= 0 ? cleanText(fields[iPetition]) || null : null;
      items.push({
        source: 'anvisa',
        itemType: 'regulation',
        externalId: `anvisa:${externalId}`,
        title: product,
        category: 'cosmetica',
        brand: company || null,
        url: 'https://consultas.anvisa.gov.br/#/cosmeticos/',
        statusLabel: isExpired ? 'vencido' : registered ? 'registro_ativo' : `notificacao_${(productStatus || 'ativa').toLowerCase()}`,
        publishedAt: iUpdated >= 0 ? isoDate(fields[iUpdated]) : null,
        extra: {
          processNumber: processNumber || null,
          registrationNumber: registration || null,
          company: company || null,
          expiresAt,
          isExpired,
          complianceBarrier: complianceBarrier(petitionType, registered),
          petitionType,
          registered,
          dataset: 'TA_CONSULTA_COSMETICOS',
        },
      });
    }

    const truncated = res.status === 206 || completeText.length < text.length;
    if (items.length === 0) {
      return {
        status: 'partial',
        reason: 'anvisa_no_keyword_matches',
        httpStatus: res.status,
        meta: {
          dataset: DATASET_URL,
          rangeBytes: RANGE_BYTES,
          truncated,
          rowsScanned,
          keywords: ctx.keywords,
        },
      };
    }

    return {
      status: 'ok',
      httpStatus: res.status,
      items,
      meta: {
        dataset: DATASET_URL,
        rangeBytes: RANGE_BYTES,
        truncated,
        rowsScanned,
        rowsMatched,
        keywords: ctx.keywords,
      },
    };
  },
};
