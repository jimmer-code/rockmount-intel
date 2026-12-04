import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PT_BR } from './pt-BR.ts';
import { detectInitialLocale, formatMessage, localeToSellerMode } from './types.ts';
import { ZH_CN } from './zh-CN.ts';

const placeholders = (text: string) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(m => m[1]).sort();

describe('message catalogues', () => {
  it('pt-BR has exactly the zh-CN keys', () => {
    assert.deepEqual(Object.keys(PT_BR).sort(), Object.keys(ZH_CN).sort());
  });

  it('every message is a non-empty trimmed string', () => {
    for (const [locale, messages] of Object.entries({ 'zh-CN': ZH_CN, 'pt-BR': PT_BR })) {
      for (const [key, value] of Object.entries(messages)) {
        assert.equal(typeof value, 'string', `${locale} ${key}`);
        assert.ok(value.length > 0 && value === value.trim(), `${locale} ${key} is empty or untrimmed`);
      }
    }
  });

  it('pt-BR contains no CJK characters', () => {
    for (const [key, value] of Object.entries(PT_BR)) assert.doesNotMatch(value, /[一-鿿]/, key);
  });

  it('each key uses the same {{placeholders}} in both locales', () => {
    for (const key of Object.keys(ZH_CN) as Array<keyof typeof ZH_CN>) {
      assert.deepEqual(placeholders(PT_BR[key]), placeholders(ZH_CN[key]), key);
    }
  });
});

describe('detectInitialLocale', () => {
  it('opens Portuguese browsers in pt-BR and everyone else in zh-CN', () => {
    for (const lang of ['pt-BR', 'pt-PT', 'pt', 'PT-br']) assert.equal(detectInitialLocale(lang), 'pt-BR', lang);
    for (const lang of ['zh-CN', 'en-US', undefined, null, '']) assert.equal(detectInitialLocale(lang), 'zh-CN', String(lang));
  });

  it('prefers a valid stored choice over the browser language', () => {
    assert.equal(detectInitialLocale('pt-BR', 'zh-CN'), 'zh-CN');
    assert.equal(detectInitialLocale('zh-CN', 'pt-BR'), 'pt-BR');
    assert.equal(detectInitialLocale('pt-BR', 'fr-FR'), 'pt-BR');
  });
});

describe('localeToSellerMode', () => {
  it('maps the detected locale to the seller mode', () => {
    for (const lang of ['pt-BR', 'pt-PT', 'pt']) assert.equal(localeToSellerMode(detectInitialLocale(lang)), 'br_local');
    for (const lang of ['zh-CN', 'en-US', undefined]) assert.equal(localeToSellerMode(detectInitialLocale(lang)), 'cn_crossborder');
  });
});

describe('formatMessage', () => {
  it('fills tokens and leaves unknown ones visible', () => {
    assert.equal(formatMessage('Ajustar para {{price}}', { price: 'R$ 78,90' }), 'Ajustar para R$ 78,90');
    assert.equal(formatMessage('{{ a }} + {{a}} = {{b}}', { a: 1 }), '1 + 1 = {{b}}');
    assert.equal(formatMessage('plain'), 'plain');
  });
});
