import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { PT_BR } from './pt-BR.ts';
import { detectInitialLocale, formatMessage, LOCALE_STORAGE_KEY, localeToSellerMode, type Locale, type SellerMode } from './types.ts';
import { ZH_CN, type I18nKey } from './zh-CN.ts';

export { detectInitialLocale, formatMessage, localeToSellerMode, LOCALES, type Locale, type SellerMode } from './types.ts';
export type { I18nKey } from './zh-CN.ts';

const MESSAGES: Record<Locale, Readonly<Record<I18nKey, string>>> = { 'zh-CN': ZH_CN, 'pt-BR': PT_BR };

export type Translate = (key: I18nKey, vars?: Readonly<Record<string, string | number>>) => string;

export interface I18nState {
  locale: Locale;
  sellerMode: SellerMode;
  setLocale: (locale: Locale) => void;
  t: Translate;
}

function translator(locale: Locale): Translate {
  const messages = MESSAGES[locale];
  return (key, vars) => formatMessage(messages[key], vars);
}

export const I18nContext = createContext<I18nState>({
  locale: 'zh-CN',
  sellerMode: 'cn_crossborder',
  setLocale: () => {},
  t: translator('zh-CN'),
});

export function useI18n(): I18nState {
  return useContext(I18nContext);
}

function readStoredLocale(): string | null {
  try {
    return window.localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() =>
    detectInitialLocale(typeof navigator === 'undefined' ? null : navigator.language, readStoredLocale()),
  );

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Private windows may refuse storage; the choice still holds for this tab.
    }
  }, []);

  const value = useMemo<I18nState>(
    () => ({ locale, sellerMode: localeToSellerMode(locale), setLocale, t: translator(locale) }),
    [locale, setLocale],
  );
  return <I18nContext value={value}>{children}</I18nContext>;
}
