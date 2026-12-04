// Locale and seller mode are one choice: a Portuguese reader sells from a Brazilian CNPJ, a Chinese
// reader sells cross-border. Pure functions only, so node:test can load this file without JSX.
import type { SellerMode } from '../domain/unitEconomics.ts';

export type { SellerMode };
export type Locale = 'zh-CN' | 'pt-BR';

export const LOCALES = ['zh-CN', 'pt-BR'] as const satisfies readonly Locale[];
export const LOCALE_STORAGE_KEY = 'rockmount_locale';

export function isLocale(value: unknown): value is Locale {
  return (LOCALES as readonly unknown[]).includes(value);
}

export function localeToSellerMode(locale: Locale): SellerMode {
  return locale === 'pt-BR' ? 'br_local' : 'cn_crossborder';
}

// A stored choice wins; otherwise any Portuguese browser language opens the Brazilian view.
export function detectInitialLocale(navLang?: string | null, stored?: string | null): Locale {
  if (isLocale(stored)) return stored;
  return navLang && /^pt/i.test(navLang) ? 'pt-BR' : 'zh-CN';
}

// Replaces {{name}} tokens; a token without a value stays visible so a missing variable is obvious.
export function formatMessage(template: string, vars?: Readonly<Record<string, string | number>>): string {
  if (!vars) return template;
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (token, name: string) => {
    const value = vars[name];
    return value === undefined ? token : String(value);
  });
}
