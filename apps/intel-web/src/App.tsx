import { lazy, Suspense, useEffect, type ComponentType, type LazyExoticComponent } from 'react';
import { DataBoundary, DataRoot } from './app/data.tsx';
import { Link, useLocation, type RouteKey } from './app/router.tsx';
import { StaticPublicProvider } from './data/provider.ts';
import { Shell } from './shell/Shell.tsx';
import { Loading, PageHead, SvgDefs } from './ui/primitives.tsx';

const PAGES: Record<RouteKey, LazyExoticComponent<ComponentType>> = {
  pulse: lazy(() => import('./pages/Pulse.tsx')),
  radar: lazy(() => import('./pages/Radar.tsx')),
  geo: lazy(() => import('./pages/Geo.tsx')),
  simulator: lazy(() => import('./pages/Simulator.tsx')),
  pipeline: lazy(() => import('./pages/Pipeline.tsx')),
};

const provider = new StaticPublicProvider('/');

function NotFound() {
  return (
    <div className="wrap page">
      <PageHead title="404 · 页面不存在">
        <Link to="/">回到今日脉搏</Link>
      </PageHead>
    </div>
  );
}

export function App() {
  const { route } = useLocation();
  const Page = route ? PAGES[route.key] : NotFound;

  useEffect(() => {
    document.title = route ? `${route.title} · Rockmount 巴西市场情报` : '页面不存在 · Rockmount';
  }, [route]);

  return (
    <DataRoot provider={provider}>
      <SvgDefs />
      <Shell>
        <DataBoundary key={route?.key ?? '404'} label={route?.label ?? '404'}>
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
    </DataRoot>
  );
}
