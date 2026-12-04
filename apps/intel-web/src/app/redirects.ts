export const LEGACY_REDIRECTS: Readonly<Record<string, { to: string; keepSearch: boolean }>> = {
  '/simulator': { to: '/', keepSearch: true },
  '/pipeline': { to: '/internal/health', keepSearch: true },
  '/radar': { to: '/pulse', keepSearch: false },
};

export function resolveLegacyRedirect(path: string, params: URLSearchParams): string | null {
  const normalizedPath = path.replace(/\/+$/, '') || '/';
  const search = params.toString();
  const mapped = LEGACY_REDIRECTS[normalizedPath];
  if (mapped) {
    return `${mapped.to}${mapped.keepSearch && search ? `?${search}` : ''}`;
  }
  if (normalizedPath === '/' && params.get('ed')) {
    return `/pulse?${search}`;
  }
  return null;
}
