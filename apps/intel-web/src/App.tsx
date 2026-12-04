import { lazy, Suspense, useEffect, type ComponentType, type LazyExoticComponent } from 'react';
import { DataBoundary, DataRoot } from './app/data.tsx';
import { resolveLegacyRedirect } from './app/redirects.ts';
import { SimulatorStateProvider } from './app/simulatorState.tsx';
import { Link, navigate, useLocation, type RouteKey } from './app/router.tsx';
import { StaticPublicProvider } from './data/provider.ts';
import { I18nProvider, useI18n } from './i18n/index.tsx';
import { Shell } from './shell/Shell.tsx';
import { Loading, PageHead, SvgDefs } from './ui/primitives.tsx';

const PAGES: Record<RouteKey, LazyExoticComponent<ComponentType>> = {
  simulator: lazy(() => import('./pages/Simulator.tsx')),
  geo: lazy(() => import('./pages/Geo.tsx')),
  pulse: lazy(() => import('./pages/Pulse.tsx')),
  health: lazy(() => import('./pages/Pipeline.tsx')),
};

const provider = new StaticPublicProvider('/');

function NotFound() {
  const { t } = useI18n();
  return (
    <div className="wrap page">
      <PageHead title={t('notFound.title')}>
        <Link to="/">{t('notFound.back')}</Link>
      </PageHead>
    </div>
  );
}

function Routes() {
  const { path, params, route } = useLocation();
  const { t } = useI18n();
  const redirectTarget = resolveLegacyRedirect(path, params);

  useEffect(() => {
    if (redirectTarget) navigate(redirectTarget, { replace: true });
  }, [redirectTarget]);

  useEffect(() => {
    document.title = route ? `${t(route.label)} · Rockmount` : `${t('notFound.title')} · Rockmount`;
  }, [route, t]);

  if (redirectTarget) return null;
  const Page = route ? PAGES[route.key] : NotFound;
  return (
    <Shell>
      <DataBoundary key={route?.key ?? '404'} label={route?.key ?? '404'}>
        <Suspense
          fallback={
            <div className="wrap page">
              <Loading rows={5} />
            </div>
          }
        >
          <Page />
        </Suspense>
      </DataBoundary>
    </Shell>
  );
}

export function App() {
  return (
    <I18nProvider>
      <DataRoot provider={provider}>
        <SvgDefs />
        <SimulatorStateProvider>
          <Routes />
        </SimulatorStateProvider>
      </DataRoot>
    </I18nProvider>
  );
}
