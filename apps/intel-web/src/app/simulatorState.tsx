// One pricing scenario shared by the sandbox (/) and the 27-state map (/geo): a price, channel,
// warehouse or tax regime set on one page is the scenario the other page computes.
import { createContext, useCallback, useContext, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { initialState, switchMode, type SimState } from '../pages/simulator/model.ts';

interface StoredSimState {
  stored: SimState;
  setStored: Dispatch<SetStateAction<SimState>>;
}

const SimulatorStateContext = createContext<StoredSimState | null>(null);

export function SimulatorStateProvider({ children }: { children: ReactNode }) {
  const { sellerMode } = useI18n();
  const [stored, setStored] = useState<SimState>(() => initialState(sellerMode));
  const value = useMemo(() => ({ stored, setStored }), [stored]);
  return <SimulatorStateContext value={value}>{children}</SimulatorStateContext>;
}

export interface SimulatorStateApi {
  state: SimState;
  set: (patch: Partial<SimState>) => void;
  replace: (next: SimState) => void;
}

// The stored scenario follows the reader's seller mode through `switchMode`, which needs the live
// CNY/BRL cross; every page that reads the scenario already holds the macro slice, so it passes it in.
export function useSimulatorState(cnyBrl: number | null): SimulatorStateApi {
  const context = useContext(SimulatorStateContext);
  if (!context) throw new Error('useSimulatorState needs <SimulatorStateProvider>');
  const { stored, setStored } = context;
  const { sellerMode } = useI18n();
  const state = useMemo(() => switchMode(stored, sellerMode, cnyBrl), [stored, sellerMode, cnyBrl]);
  const set = useCallback(
    (patch: Partial<SimState>) => setStored(prev => ({ ...switchMode(prev, sellerMode, cnyBrl), ...patch, preset: null })),
    [setStored, sellerMode, cnyBrl],
  );
  return { state, set, replace: setStored };
}
