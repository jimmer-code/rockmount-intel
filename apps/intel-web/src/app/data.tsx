import { createContext, use, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { EditionArchiveSnapshot, PrivateOverlayBundle, PublicSnapshotFileKey, PublicSnapshotFileMap } from '../data/contract.ts';
import { localFileOverlay, NO_OVERLAY, type PrivateOverlayStore } from '../data/overlay.ts';
import { StaticPublicProvider } from '../data/provider.ts';
import { Boundary } from '../ui/primitives.tsx';

const ProviderContext = createContext<StaticPublicProvider>(new StaticPublicProvider('/'));

export function useProvider(): StaticPublicProvider {
  return useContext(ProviderContext);
}

// An error boundary whose retry button actually refetches the slices that failed.
export function DataBoundary({ label, children }: { label: string; children: ReactNode }) {
  const provider = useProvider();
  return (
    <Boundary label={label} onRetry={() => provider.retryFailed()}>
      {children}
    </Boundary>
  );
}

// Suspends until the slice arrives; failures surface in the nearest <Boundary>.
export function useSnapshot<K extends PublicSnapshotFileKey>(file: K): PublicSnapshotFileMap[K] {
  return use(useProvider().loadPublicSnapshot(file));
}

type Snapshots<K extends readonly PublicSnapshotFileKey[]> = {
  [I in keyof K]: K[I] extends PublicSnapshotFileKey ? PublicSnapshotFileMap[K[I]] : never;
};

// Starts every requested slice before suspending on any of them, so a page's slices load in
// parallel instead of as a waterfall of sequential `use()` calls.
export function useSnapshots<const K extends readonly PublicSnapshotFileKey[]>(...files: K): Snapshots<K> {
  const provider = useProvider();
  const pending = files.map(file => provider.loadPublicSnapshot(file));
  return pending.map(promise => use(promise)) as Snapshots<K>;
}

export function useEdition(date: string): EditionArchiveSnapshot {
  return use(useProvider().loadEdition(date));
}

interface OverlayState {
  overlay: PrivateOverlayBundle | null;
  store: PrivateOverlayStore['kind'];
  previewLocal: (bundle: PrivateOverlayBundle) => void;
  disconnect: () => void;
}

const OverlayContext = createContext<OverlayState>({
  overlay: null,
  store: 'none',
  previewLocal: () => {},
  disconnect: () => {},
});

export function useOverlay(): OverlayState {
  return useContext(OverlayContext);
}

export function DataRoot({ provider, children }: { provider: StaticPublicProvider; children: ReactNode }) {
  const [store, setStore] = useState<PrivateOverlayStore>(NO_OVERLAY);
  const [overlay, setOverlay] = useState<PrivateOverlayBundle | null>(null);

  // A deployment may hand the provider a tenant store; the public site's provider returns null.
  useEffect(() => {
    let live = true;
    void provider.loadPrivateOverlay().then(bundle => {
      if (live && bundle) {
        setOverlay(bundle);
        setStore({ kind: 'tenant_api', load: async () => bundle });
      }
    });
    return () => {
      live = false;
    };
  }, [provider]);

  const previewLocal = useCallback((bundle: PrivateOverlayBundle) => {
    const next = localFileOverlay(bundle);
    setStore(next);
    void next.load().then(setOverlay);
  }, []);

  const disconnect = useCallback(() => {
    setStore(NO_OVERLAY);
    setOverlay(null);
  }, []);

  return (
    <ProviderContext value={provider}>
      <OverlayContext value={{ overlay, store: store.kind, previewLocal, disconnect }}>{children}</OverlayContext>
    </ProviderContext>
  );
}
