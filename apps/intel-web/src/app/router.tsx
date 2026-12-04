// A history router sized for a few static pages. Page state that should survive a reload
// or a shared link (selected concept, state, CEP, edition) lives in the query string.
import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';
import type { I18nKey } from '../i18n/zh-CN.ts';

export type RouteKey = 'simulator' | 'geo' | 'pulse' | 'health';

export interface RouteDef {
  key: RouteKey;
  path: string;
  label: I18nKey;
}

export const ROUTES: readonly RouteDef[] = [
  { key: 'simulator', path: '/', label: 'nav.simulator' },
  { key: 'geo', path: '/geo', label: 'nav.geo' },
  { key: 'pulse', path: '/pulse', label: 'nav.pulse' },
  { key: 'health', path: '/internal/health', label: 'nav.health' },
];

// The masthead's entries; the internal health page stays reachable only by its URL.
export const NAV_ROUTES: readonly RouteDef[] = ROUTES.filter(r => r.key !== 'health');

export { LEGACY_REDIRECTS, resolveLegacyRedirect } from './redirects.ts';

const NAV_EVENT = 'rockmount:navigate';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange);
  window.addEventListener(NAV_EVENT, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(NAV_EVENT, onChange);
  };
}

const snapshot = () => `${window.location.pathname}${window.location.search}`;

export function useLocation(): { path: string; params: URLSearchParams; route: RouteDef | null } {
  const href = useSyncExternalStore(subscribe, snapshot, () => '/');
  const url = new URL(href, 'http://local');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  return { path, params: url.searchParams, route: ROUTES.find(r => r.path === path) ?? null };
}

export function navigate(to: string, { replace = false }: { replace?: boolean } = {}): void {
  const before = window.location.pathname;
  window.history[replace ? 'replaceState' : 'pushState'](null, '', to);
  window.dispatchEvent(new Event(NAV_EVENT));
  if (new URL(to, window.location.href).pathname !== before) window.scrollTo({ top: 0 });
}

// Updates one query parameter of the current page without adding a history entry per keystroke.
export function setParam(key: string, value: string | null, { replace = false } = {}): void {
  const url = new URL(window.location.href);
  if (value === null) url.searchParams.delete(key);
  else url.searchParams.set(key, value);
  navigate(`${url.pathname}${url.search}${url.hash}`, { replace });
}

export function Link({ to, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const handle = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={handle} {...rest} />;
}
