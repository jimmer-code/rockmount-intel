import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_MONTHLY_UNITS,
  auditCsvBatch,
  exportAuditReportCsv,
  formatAuditDiagnosticShareText,
  generateCsvTemplate,
  parseCsvText,
  parseLocalizedNumber,
  type CsvAuditRow,
} from './csvAudit.ts';

const BR_BATCH = [
  'SKU;Plataforma;Preço (BRL);Custo (BRL);Frete último trecho (BRL);Origem;Destino;Regime;Devolução (%);Afiliado (%);ACOS (%)',
  'ML-79-CLIFF;Mercado Livre;79,00;30,00;6,00;SP;RJ;Simples;5;0;0',
  'SHOPEE-82-CLIFF;Shopee;82,00;40,00;5,00;SP;SP;Simples;5;0;0',
  'LOSS-SHOPEE-CLIFF;Shopee;82,00;70,00;5,00;SP;SP;Simples;5;0;0',
  'HEALTHY-SHOPEE;Shopee;49,90;15,00;4,00;SP;SP;Simples;4;0;0',
  'THIN-AMAZON;Amazon;59,90;35,00;6,00;SP;SP;Simples;5;0;0',
  'OK-ML-LP;Mercado Livre;119,90;40,00;6,00;SP;RS;Lucro Presumido;4;0;0',
  'MALFORMED-NO-PRICE;Shopee;;30,00;5,00;SP;SP;Simples;5;0;0',
  'MALFORMED-BAD-COST;Shopee;49,90;abc;5,00;SP;SP;Simples;5;0;0',
  'OK-AMZ;Amazon;89,90;30,00;8,00;SP;BA;Simples;3;0;0',
  'SHOPEE-79-THIN;Shopee;79,00;35,00;5,00;SP;SP;Simples;5;0;0',
].join('\n');

function bySku(rows: readonly CsvAuditRow[], sku: string): CsvAuditRow {
  const row = rows.find(candidate => candidate.sku === sku);
  assert.ok(row, `expected an audited row for ${sku}`);
  return row;
}

function close(actual: number, expected: number, epsilon = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} !== ${expected}`);
}

describe('parseCsvText', () => {
  it('strips the BOM, normalizes CRLF and reads Brazilian semicolon files with quoted fields', () => {
    const text = '\uFEFFSKU;Produto;Preço\r\nA-1;"Camiseta ""Premium""";79,00\r\n\r\nB-2;"Blusa; verão\nlinha 2";82,00\r\n';
    const parsed = parseCsvText(text);

    assert.equal(parsed.delimiter, ';');
    assert.deepEqual(parsed.headers, ['SKU', 'Produto', 'Preço']);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[0]?.[1], 'Camiseta "Premium"');
    assert.equal(parsed.rows[1]?.[1], 'Blusa; verão\nlinha 2');
    assert.equal(parsed.rows[1]?.[2], '82,00');
  });

  it('detects the comma delimiter while ignoring commas inside quoted header cells', () => {
    const parsed = parseCsvText('SKU,Price,Note\nA-1,49.90,"hello, world"\n');

    assert.equal(parsed.delimiter, ',');
    assert.deepEqual(parsed.headers, ['SKU', 'Price', 'Note']);
    assert.deepEqual(parsed.rows, [['A-1', '49.90', 'hello, world']]);
  });

  it('ignores a comma inside a quoted header when counting semicolons', () => {
    const parsed = parseCsvText('"SKU, name";Price;Cost\nA;79,00;30,00\n');

    assert.equal(parsed.delimiter, ';');
    assert.deepEqual(parsed.headers, ['SKU, name', 'Price', 'Cost']);
    assert.deepEqual(parsed.rows, [['A', '79,00', '30,00']]);
  });

  it('returns empty headers and rows for an empty file', () => {
    assert.deepEqual(parseCsvText(''), { delimiter: ',', headers: [], rows: [] });
  });
});

describe('parseLocalizedNumber', () => {
  it('reads Brazilian and standard decimals', () => {
    assert.equal(parseLocalizedNumber('49,90'), 49.9);
    assert.equal(parseLocalizedNumber('1.234,56'), 1234.56);
    assert.equal(parseLocalizedNumber('79,00'), 79);
    assert.equal(parseLocalizedNumber('49.90'), 49.9);
    assert.equal(parseLocalizedNumber('1,234.56'), 1234.56);
    assert.equal(parseLocalizedNumber('1.234'), 1234);
    assert.equal(parseLocalizedNumber('-12,50'), -12.5);
    assert.equal(parseLocalizedNumber('(12,50)'), -12.5);
  });

  it('strips currency, percent and non-breaking spaces', () => {
    assert.equal(parseLocalizedNumber('R$ 1.234,56'), 1234.56);
    assert.equal(parseLocalizedNumber('US$ 1,234.56'), 1234.56);
    assert.equal(parseLocalizedNumber('¥ 1,234.56'), 1234.56);
    assert.equal(parseLocalizedNumber('R$\u00A049,90'), 49.9);
    assert.equal(parseLocalizedNumber('5%'), 5);
    assert.equal(parseLocalizedNumber('12 BRL'), 12);
  });

  it('rejects empty or non-numeric garbage', () => {
    assert.equal(parseLocalizedNumber(''), null);
    assert.equal(parseLocalizedNumber('   '), null);
    assert.equal(parseLocalizedNumber('abc'), null);
    assert.equal(parseLocalizedNumber('12abc'), null);
    assert.equal(parseLocalizedNumber('NaN'), null);
    assert.equal(parseLocalizedNumber('49,'), null);
  });
});

describe('auditCsvBatch', () => {
  const result = auditCsvBatch(BR_BATCH, {
    sellerMode: 'br_local',
    fx: null,
    usdBrl: null,
    defaultSimplesRatePct: 6,
  });

  it('audits every valid row and reports malformed rows without aborting the batch', () => {
    assert.equal(result.delimiter, ';');
    assert.deepEqual(result.summary, {
      totalRows: 10,
      auditedCount: 8,
      lossCount: 1,
      cliffCount: 2,
      thinCount: 2,
      healthyCount: 3,
      errorCount: 2,
      lossOrThinCount: 3,
      bleedingSkuCount: 3,
      totalMonthlyBleedBrl: 1413.05,
      totalMonthlyUnits: 240,
      hasVolumeColumn: false,
      defaultMonthlyUnits: DEFAULT_MONTHLY_UNITS,
      mappedFields: [
        'sku',
        'channel',
        'sellingPriceBrl',
        'cost',
        'lastMileBrl',
        'originUf',
        'destUf',
        'taxKind',
        'returnRatePct',
        'affiliateCommissionPct',
        'acosPct',
      ],
    });
    assert.deepEqual(result.errors.map(error => [error.line, error.reason]), [
      [8, 'invalid_price'],
      [9, 'invalid_cost'],
    ]);
    assert.equal(result.errors[0]?.sku, 'MALFORMED-NO-PRICE');
    assert.equal(result.errors[1]?.sku, 'MALFORMED-BAD-COST');
  });

  it('flags the Mercado Livre R$79 cliff and recommends R$78.90', () => {
    const row = bySku(result.rows, 'ML-79-CLIFF');

    assert.equal(row.channel, 'mercadolivre');
    assert.equal(row.destUf, 'RJ');
    assert.equal(row.status, 'cliff');
    assert.ok(row.netProfitBrl > 0);
    assert.equal(row.cliffAlert?.severity, 'in_dead_zone');
    assert.equal(row.cliffAlert?.cliffPriceBrl, 79);
    assert.equal(row.recommendedSafePriceBrl, 78.9);
  });

  it('flags the Shopee R$82 cliff and recommends R$79.90', () => {
    const row = bySku(result.rows, 'SHOPEE-82-CLIFF');

    assert.equal(row.channel, 'shopee_br');
    assert.equal(row.status, 'cliff');
    assert.ok(row.netProfitBrl > 0);
    assert.equal(row.cliffAlert?.cliffPriceBrl, 80);
    assert.equal(row.recommendedSafePriceBrl, 79.9);
  });

  it('keeps the cliff alert on a row that is both losing money and trapped in the dead zone', () => {
    const row = bySku(result.rows, 'LOSS-SHOPEE-CLIFF');

    assert.equal(row.status, 'loss');
    assert.ok(row.netProfitBrl < 0);
    assert.equal(row.cliffAlert?.severity, 'in_dead_zone');
    assert.equal(row.cliffAlert?.cliffPriceBrl, 80);
    assert.ok((row.cliffAlert?.recommendedProfitBrl ?? 0) <= 0);
    assert.ok(row.breakEvenPriceBrl !== null);
    assert.equal(row.recommendedSafePriceBrl, Math.ceil(row.breakEvenPriceBrl! * 100) / 100);
  });

  it('computes exact unit and monthly bleeding without double-counting a loss row in a cliff', () => {
    const ml = bySku(result.rows, 'ML-79-CLIFF');
    close(ml.unitBleedBrl, 12.5721);
    close(ml.monthlyBleedBrl, 377.16);

    const shopee = bySku(result.rows, 'SHOPEE-82-CLIFF');
    close(shopee.unitBleedBrl, 5.3497);
    close(shopee.monthlyBleedBrl, 160.49);

    const loss = bySku(result.rows, 'LOSS-SHOPEE-CLIFF');
    assert.ok(loss.cliffAlert !== null);
    close(loss.unitBleedBrl, 29.18);
    close(loss.monthlyBleedBrl, 875.4);
    assert.ok(loss.unitBleedBrl < -loss.netProfitBrl + loss.cliffAlert.profitDeltaBrl);

    assert.equal(result.summary.lossOrThinCount, 3);
    assert.equal(result.summary.bleedingSkuCount, 3);
    assert.equal(result.summary.totalMonthlyBleedBrl, 1413.05);
  });

  it('separates healthy, thin and loss rows and normalizes the tax regime', () => {
    const healthy = bySku(result.rows, 'HEALTHY-SHOPEE');
    assert.equal(healthy.status, 'healthy');
    assert.equal(healthy.recommendedSafePriceBrl, null);
    assert.ok((healthy.netMarginPct ?? 0) >= 15);

    const thin = bySku(result.rows, 'THIN-AMAZON');
    assert.equal(thin.status, 'thin');
    assert.ok((thin.netMarginPct ?? 0) > 0 && (thin.netMarginPct ?? 0) < 15);

    const loss = bySku(result.rows, 'LOSS-SHOPEE-CLIFF');
    assert.equal(loss.status, 'loss');

    const presumido = bySku(result.rows, 'OK-ML-LP');
    assert.equal(presumido.taxKind, 'local_lucro_presumido');
    assert.equal(presumido.destUf, 'RS');
  });

  it('falls back to the default origin and last mile when a column is missing', () => {
    const csv = 'SKU;Preço (BRL);Custo (BRL)\nA;49,90;15,00\n';
    const parsed = auditCsvBatch(csv, { sellerMode: 'br_local', fx: null, usdBrl: null });

    assert.equal(parsed.summary.errorCount, 0);
    assert.equal(parsed.rows[0]?.originUf, 'SP');
    assert.equal(parsed.rows[0]?.destUf, 'SP');
    assert.equal(parsed.rows[0]?.lastMileBrl, 6);
  });

  it('maps monthly volume aliases and falls back to the default only when a cell is unusable', () => {
    for (const [header, units] of [['月销量', '12'], ['Vendas/mês', '13'], ['orders_30d', '14']] as const) {
      const csv = `SKU;Plataforma;Preço (BRL);Custo (BRL);${header}\nA;Shopee;49,90;15,00;${units}\n`;
      const parsed = auditCsvBatch(csv, { sellerMode: 'br_local', fx: null, usdBrl: null });
      assert.equal(parsed.rows[0]?.monthlyUnits, Number(units), header);
      assert.equal(parsed.rows[0]?.monthlyUnitsSource, 'csv', header);
      assert.equal(parsed.summary.hasVolumeColumn, true, header);
    }

    const csv = [
      'SKU;Plataforma;Preço (BRL);Custo (BRL);Vendas/mês',
      'CSV-VOLUME;Shopee;49,90;15,00;12',
      'DEFAULT-VOLUME;Shopee;49,90;15,00;',
      'NEGATIVE-VOLUME;Shopee;49,90;15,00;-2',
    ].join('\n');
    const parsed = auditCsvBatch(csv, { sellerMode: 'br_local', fx: null, usdBrl: null, defaultMonthlyUnits: 45 });
    assert.equal(bySku(parsed.rows, 'CSV-VOLUME').monthlyUnits, 12);
    assert.equal(bySku(parsed.rows, 'CSV-VOLUME').monthlyUnitsSource, 'csv');
    assert.equal(bySku(parsed.rows, 'DEFAULT-VOLUME').monthlyUnits, 45);
    assert.equal(bySku(parsed.rows, 'DEFAULT-VOLUME').monthlyUnitsSource, 'default');
    assert.equal(bySku(parsed.rows, 'NEGATIVE-VOLUME').monthlyUnits, 45);
    assert.equal(bySku(parsed.rows, 'NEGATIVE-VOLUME').monthlyUnitsSource, 'default');
    assert.equal(parsed.summary.totalMonthlyUnits, 102);
    assert.equal(parsed.summary.defaultMonthlyUnits, 45);
  });

  it('keeps ERP alias precedence for cost, first mile, reverse freight and monthly volume', () => {
    const csv = [
      'Código;Valor unitário;Preço de custo;Frete internacional;Frete reverso;Frete;Vendas/mês',
      'ALIAS-1;49,90;15,00;2,00;3,00;6,00;9',
    ].join('\n');
    const parsed = auditCsvBatch(csv, {
      sellerMode: 'cn_crossborder',
      fx: { kind: 'published', cnyBrl: 0.8 },
      usdBrl: null,
    });

    assert.equal(parsed.summary.errorCount, 0);
    const row = parsed.rows[0]!;
    assert.equal(row.sku, 'ALIAS-1');
    assert.equal(row.sellingPriceBrl, 49.9);
    close(row.landedCostBrl, 13.6);
    close(row.returnsLossBrl, 2.645);
    assert.equal(row.monthlyUnits, 9);
    assert.equal(row.monthlyUnitsSource, 'csv');
    assert.deepEqual(parsed.summary.mappedFields, [
      'sku',
      'sellingPriceBrl',
      'cost',
      'firstMile',
      'reverseShippingBrl',
      'lastMileBrl',
      'monthlyUnits',
    ]);
  });

  it('applies row-level fulfillment only to its own marketplace and falls back safely', () => {
    const csv = [
      'SKU;Plataforma;Preço (BRL);Custo (BRL);Frete último trecho (BRL);Fulfillment',
      'AMZ-FBA;Amazon;82,00;30,00;6,00;FBA',
      'AMZ-SELF;Amazon;82,00;30,00;6,00;Envio próprio',
      'ML-FULL;Mercado Livre;49,90;15,00;6,00;Full',
      'ML-CARRIER;Mercado Livre;49,90;15,00;6,00;Correios',
    ].join('\n');
    const parsed = auditCsvBatch(csv, {
      sellerMode: 'br_local',
      fx: null,
      usdBrl: null,
      channelFeeOptions: { mlFulfillment: 'flex', amazonFulfillment: 'self' },
    });

    assert.equal(parsed.summary.errorCount, 0);
    const fba = bySku(parsed.rows, 'AMZ-FBA');
    close(fba.lastMileBrl, 12.45);
    assert.equal(fba.cliffAlert?.cliffPriceBrl, 79);
    assert.ok((fba.escapePriceBrl ?? 0) > 82);

    const self = bySku(parsed.rows, 'AMZ-SELF');
    close(self.lastMileBrl, 6);
    assert.equal(self.cliffAlert, null);

    close(bySku(parsed.rows, 'ML-FULL').lastMileBrl, 6.25);
    close(bySku(parsed.rows, 'ML-CARRIER').lastMileBrl, 6);
  });

  it('uses conservative reverse shipping by default and honors explicit zero, CSV and affiliate defaults', () => {
    const csv = 'SKU;Plataforma;Preço (BRL);Custo (BRL);Devolução (%)\nA;Shopee;49,90;15,00;4\n';
    const conservative = auditCsvBatch(csv, { sellerMode: 'br_local', fx: null, usdBrl: null }).rows[0]!;
    const explicitZero = auditCsvBatch(csv, { sellerMode: 'br_local', fx: null, usdBrl: null, defaultReverseShippingBrl: 0 }).rows[0]!;
    close(conservative.returnsLossBrl, 2.396);
    close(explicitZero.returnsLossBrl, 1.996);

    const csvReverse = 'SKU;Plataforma;Preço (BRL);Custo (BRL);Devolução (%);逆向运费\nA;Shopee;49,90;15,00;4;20\n';
    const csvOverride = auditCsvBatch(csvReverse, { sellerMode: 'br_local', fx: null, usdBrl: null }).rows[0]!;
    close(csvOverride.returnsLossBrl, 2.796);

    const tiktokCsv = 'SKU;Plataforma;Preço (BRL);Custo (BRL)\nTT;TikTok Shop;69,90;18,00\n';
    const noAffiliateDefault = auditCsvBatch(tiktokCsv, { sellerMode: 'br_local', fx: null, usdBrl: null }).rows[0]!;
    const withAffiliateDefault = auditCsvBatch(tiktokCsv, {
      sellerMode: 'br_local',
      fx: null,
      usdBrl: null,
      defaultAffiliateCommissionPct: 12,
    }).rows[0]!;
    close(withAffiliateDefault.platformAndAffiliateFeeBrl - noAffiliateDefault.platformAndAffiliateFeeBrl, 7.9686);
  });

  it('reports a missing exchange rate instead of throwing', () => {
    const csv = 'SKU,Platform,Price (BRL),Cost (RMB)\nA,Shopee,49.90,12.00\n';
    const parsed = auditCsvBatch(csv, { sellerMode: 'cn_crossborder', fx: null, usdBrl: null });

    assert.equal(parsed.summary.errorCount, 1);
    assert.equal(parsed.errors[0]?.reason, 'missing_fx');
  });
});

describe('generateCsvTemplate', () => {
  it('round-trips the pt-BR template with semicolons, comma decimals and zero errors', () => {
    const template = generateCsvTemplate('pt-BR');
    assert.ok(template.startsWith('\uFEFF'));

    const parsed = parseCsvText(template);
    assert.equal(parsed.delimiter, ';');
    assert.ok(template.includes('82,00'));
    assert.ok(template.includes('79,00'));
    assert.ok(template.includes('49,90'));

    const audited = auditCsvBatch(template, { sellerMode: 'br_local', fx: null, usdBrl: null });
    assert.equal(audited.delimiter, ';');
    assert.equal(audited.summary.auditedCount, 6);
    assert.equal(audited.summary.errorCount, 0);
    assert.equal(audited.summary.cliffCount, 3);
    assert.equal(audited.summary.lossCount, 1);
    assert.ok(audited.summary.totalMonthlyBleedBrl > 0);
    assert.equal(audited.summary.hasVolumeColumn, true);
    const amazon = bySku(audited.rows, 'AMZ-82-PENHASCO');
    assert.equal(amazon.cliffAlert?.cliffPriceBrl, 79);
    assert.ok((amazon.escapePriceBrl ?? 0) > 82);
  });

  it('round-trips the zh-CN template with commas, CN headers, RMB costs and zero errors', () => {
    const template = generateCsvTemplate('zh-CN');
    assert.ok(template.startsWith('\uFEFF'));
    assert.ok(template.includes('采购成本 (RMB)'));
    assert.ok(template.includes('82.00'));

    const parsed = parseCsvText(template);
    assert.equal(parsed.delimiter, ',');

    const audited = auditCsvBatch(template, {
      sellerMode: 'cn_crossborder',
      fx: { kind: 'published', cnyBrl: 0.8 },
      usdBrl: 6.2,
    });
    assert.equal(audited.summary.auditedCount, 6);
    assert.equal(audited.summary.errorCount, 0);
    assert.equal(audited.summary.cliffCount, 3);
    assert.equal(audited.summary.lossCount, 1);
    assert.ok(audited.summary.totalMonthlyBleedBrl > 0);
    assert.equal(audited.summary.hasVolumeColumn, true);
    const amazon = bySku(audited.rows, 'AMZ-82-CLIFF');
    assert.equal(amazon.cliffAlert?.cliffPriceBrl, 79);
    assert.ok((amazon.escapePriceBrl ?? 0) > 82);
  });
});

describe('exportAuditReportCsv', () => {
  const csv = [
    'SKU;Plataforma;Preço (BRL);Custo (BRL);Frete último trecho (BRL);Origem;Destino;Regime;Devolução (%)',
    '=cmd|\' /C calc\'!A0;Shopee;49,90;15,00;4,00;SP;SP;Simples;4',
    'LOSS-SHOPEE;Shopee;82,00;70,00;5,00;SP;SP;Simples;5',
    '"Blusa; ""verão""";Shopee;59,90;15,00;4,00;SP;SP;Simples;4',
  ].join('\n');
  const audit = auditCsvBatch(csv, { sellerMode: 'br_local', fx: null, usdBrl: null });

  it('exports pt-BR with a BOM, semicolons, comma decimals and escaped quotes', () => {
    const report = exportAuditReportCsv(audit, 'pt-BR');
    assert.ok(report.startsWith('\uFEFF'));
    assert.ok(report.includes(';'));
    assert.ok(report.includes('49,90'));
    assert.ok(report.includes('Vendas/mês'));
    assert.ok(report.includes('Vazamento mensal (BRL)'));
    assert.ok(report.includes('Preço de escape (BRL)'));
    assert.ok(report.includes('Saudável'));
    assert.ok(report.includes('Perda'));
    assert.ok(report.includes('"Blusa; ""verão"""'));
  });

  it('guards spreadsheet formula injection on text cells but keeps numbers clean', () => {
    const report = exportAuditReportCsv(audit, 'pt-BR');
    assert.ok(report.includes("'=cmd"));
    assert.ok(!report.includes("'49,90"));

    const zhReport = exportAuditReportCsv(audit, 'zh-CN');
    assert.ok(zhReport.startsWith('\uFEFF'));
    assert.ok(zhReport.includes("'=cmd"));
    assert.ok(zhReport.includes('49.90'));
    assert.ok(zhReport.includes('月失血 (BRL)'));
    assert.ok(zhReport.includes('逃逸价 (BRL)'));
    assert.ok(zhReport.includes('健康'));
  });
});

describe('exportAuditReportCsv repricing actions', () => {
  it('includes source line, monthly bleeding, recommended safe price and escape price', () => {
    const csv = [
      'SKU;Plataforma;Preço (BRL);Custo (BRL);Vendas/mês',
      'ML-79;Mercado Livre;79,00;30,00;60',
      ';Shopee;49,90;15,00;10',
    ].join('\n');
    const audit = auditCsvBatch(csv, { sellerMode: 'br_local', fx: null, usdBrl: null });
    const report = exportAuditReportCsv(audit, 'pt-BR');

    assert.ok(report.includes('Linha;SKU;Canal;Preço (BRL);Vendas/mês'));
    assert.ok(report.includes('2;ML-79;Mercado Livre'));
    assert.ok(report.includes('3;;Shopee'));
    assert.ok(report.includes('754,33'));
    assert.ok(report.includes('78,90'));
    assert.ok(report.includes('95,14'));

    const zhReport = exportAuditReportCsv(audit, 'zh-CN');
    assert.ok(zhReport.includes('行号,SKU,平台,售价 (BRL),月销量'));
    assert.ok(zhReport.includes('2,ML-79,Mercado Livre'));
    assert.ok(zhReport.includes('3,,Shopee'));
    assert.ok(zhReport.includes('754.33'));
    assert.ok(zhReport.includes('78.90'));
    assert.ok(zhReport.includes('95.14'));
  });
});

describe('formatAuditDiagnosticShareText', () => {
  it('produces a zero-PII aggregate summary in zh-CN and pt-BR with channel-accurate cliff thresholds', () => {
    const ptAudit = auditCsvBatch(generateCsvTemplate('pt-BR'), { sellerMode: 'br_local', fx: null, usdBrl: null });
    const ptText = formatAuditDiagnosticShareText(ptAudit, 'pt-BR');
    assert.ok(ptText.includes('6 SKUs analisados'));
    assert.ok(ptText.includes('no degrau de R$79/R$80'));
    assert.ok(ptText.includes('vazamento estimado de R$'));
    assert.doesNotMatch(ptText, /[一-鿿]/);
    assert.doesNotMatch(ptText, /SHOPEE-82-PENHASCO|Kit organizador|82,00|40,00/);

    const zhAudit = auditCsvBatch(generateCsvTemplate('zh-CN'), {
      sellerMode: 'cn_crossborder',
      fx: { kind: 'published', cnyBrl: 0.8 },
      usdBrl: 6.2,
    });
    const zhText = formatAuditDiagnosticShareText(zhAudit, 'zh-CN');
    assert.ok(zhText.includes('共扫描 6 个 SKU'));
    assert.ok(zhText.includes('踩中R$79/R$80 悬崖 3 个'));
    assert.ok(zhText.includes('预计每月失血 R$'));
    assert.doesNotMatch(zhText, /SHOPEE-82-CLIFF|收纳套装|82\.00|40\.00/);

    const noCliffAudit = auditCsvBatch('SKU;Plataforma;Preço (BRL);Custo (BRL)\nOK-1;Shopee;49,90;15,00', {
      sellerMode: 'br_local',
      fx: null,
      usdBrl: null,
    });
    assert.ok(formatAuditDiagnosticShareText(noCliffAudit, 'zh-CN').includes('踩中价格悬崖 0 个'));
    assert.ok(formatAuditDiagnosticShareText(noCliffAudit, 'pt-BR').includes('0 no degrau de preço'));
    assert.ok(!formatAuditDiagnosticShareText(noCliffAudit, 'zh-CN').includes('R$79/R$80'));
  });
});

describe('auditCsvBatch strict field validation and Remessa channel guard', () => {
  it('uses explicit context defaults when columns are omitted instead of fabricating Shopee', () => {
    const csv = ['SKU;Preço (BRL);Custo (BRL)', 'ML-1;79,00;30,00'].join('\n');
    const res = auditCsvBatch(csv, {
      sellerMode: 'br_local',
      fx: null,
      usdBrl: null,
      defaultChannel: 'mercadolivre',
      defaultTaxKind: 'local_simples',
      defaultOriginUf: 'SP',
      defaultDestUf: 'SP',
    });
    assert.equal(res.errors.length, 0);
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0]!.channel, 'mercadolivre');
    assert.equal(res.rows[0]!.status, 'cliff');
    assert.equal(res.rows[0]!.recommendedSafePriceBrl, 78.9);
  });

  it('rejects non-empty unrecognized channel, tax regime, and UF codes as row errors', () => {
    const csv = [
      'SKU;Plataforma;Preço (BRL);Custo (BRL);Origem;Destino;Regime',
      'BAD-CH;Magazine Luiza;50,00;15,00;SP;SP;Simples',
      'BAD-TAX;Shopee;50,00;15,00;SP;SP;Lucro Real',
      'BAD-ORIG;Shopee;50,00;15,00;XX;SP;Simples',
      'BAD-DEST;Shopee;50,00;15,00;SP;ZZ;Simples',
      'GOOD-1;Shopee;50,00;15,00;SP;SP;Simples',
    ].join('\n');
    const res = auditCsvBatch(csv, { sellerMode: 'br_local', fx: null, usdBrl: null });
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0]!.sku, 'GOOD-1');
    assert.deepEqual(
      res.errors.map(e => [e.sku, e.reason]),
      [
        ['BAD-CH', 'invalid_channel'],
        ['BAD-TAX', 'invalid_tax_kind'],
        ['BAD-ORIG', 'invalid_origin_uf'],
        ['BAD-DEST', 'invalid_dest_uf'],
      ],
    );
  });

  it('rejects Remessa Conforme rows on local-CNPJ-only channels instead of marking them healthy', () => {
    const csv = [
      'SKU,平台,售价 (BRL),采购成本 (RMB),税制',
      'TT-REM,TikTok Shop,49.90,12.00,Remessa Conforme',
      'SH-REM,Shopee,49.90,12.00,Remessa Conforme',
    ].join('\n');
    const res = auditCsvBatch(csv, {
      sellerMode: 'cn_crossborder',
      fx: { kind: 'published', cnyBrl: 0.8 },
      usdBrl: 5.4,
    });
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0]!.sku, 'SH-REM');
    assert.equal(res.errors.length, 1);
    assert.equal(res.errors[0]!.sku, 'TT-REM');
    assert.equal(res.errors[0]!.reason, 'remessa_channel_unsupported');
  });

  it('rejects Remessa Conforme rows in br_local mode instead of silently rewriting to Simples', () => {
    const csv = [
      'SKU;Plataforma;Preço (BRL);Custo (BRL);Regime',
      'BR-TT;TikTok Shop;69,90;18,00;Remessa Conforme',
      'BR-ML;Mercado Livre;99,90;24,00;Remessa Conforme',
      'BR-AMZ;Amazon;89,90;20,00;Remessa Conforme',
      'BR-SH;Shopee;49,90;16,00;Remessa Conforme',
      'BR-OK;Shopee;49,90;16,00;Simples',
    ].join('\n');
    const res = auditCsvBatch(csv, { sellerMode: 'br_local', fx: null, usdBrl: null });
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0]!.sku, 'BR-OK');
    assert.deepEqual(
      res.errors.map(e => [e.sku, e.reason]),
      [
        ['BR-TT', 'remessa_channel_unsupported'],
        ['BR-ML', 'remessa_channel_unsupported'],
        ['BR-AMZ', 'remessa_channel_unsupported'],
        ['BR-SH', 'remessa_channel_unsupported'],
      ],
    );
  });
});
