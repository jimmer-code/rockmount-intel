import { Component, Fragment, type ContextType, useEffect, useLayoutEffect, useRef, useState, type ErrorInfo, type ReactNode, type RefObject } from 'react';
import type { ConnectorHealthStatus } from '../data/contract.ts';
import { I18nContext, useI18n } from '../i18n/index.tsx';

export function BrandMark({ className = 'brand__mark' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" aria-hidden="true">
      <path d="M2 26 L12.5 8 L18 17.5 L21.5 12 L30 26 Z" fill="currentColor" />
      <path d="M2 29.5 H30" stroke="var(--accent)" strokeWidth="2.2" />
    </svg>
  );
}

export function PageHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="ph">
      <h1>{title}</h1>
      {children ? <div className="ph__meta">{children}</div> : null}
    </header>
  );
}

export function Panel({
  title,
  meta,
  id,
  className = '',
  children,
}: {
  title: ReactNode;
  meta?: ReactNode;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`panel ${className}`} id={id}>
      <header className="panel__head">
        <h2>{title}</h2>
        {meta ? <span className="panel__meta">{meta}</span> : null}
      </header>
      {children}
    </section>
  );
}

// A signed change with its direction arrow; `good` says which direction reads as favourable.
export function Delta({ value, digits = 2, good = 'up', suffix = '%' }: { value: number | null; digits?: number; good?: 'up' | 'down' | 'none'; suffix?: string }) {
  const { locale } = useI18n();
  if (value === null || !Number.isFinite(value)) return <span className="delta">—</span>;
  const sign = value > 0 ? '+' : value < 0 ? '−' : '±';
  const arrow = value > 0 ? '▲' : value < 0 ? '▼' : '';
  const tone = good === 'none' || value === 0 ? '' : (value > 0) === (good === 'up') ? 'up' : 'down';
  const text = Math.abs(value).toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (
    <span className={`delta ${tone}`}>
      {arrow ? <span aria-hidden="true">{arrow}</span> : null}
      {sign}
      {text}
      {suffix}
    </span>
  );
}

export function Tile({ label, value, sub, foot, className = '' }: { label: ReactNode; value: ReactNode; sub?: ReactNode; foot?: ReactNode; className?: string }) {
  return (
    <div className={`tile ${className}`}>
      <div className="tile__label">{label}</div>
      <div className="tile__value fig">{value}</div>
      {sub ? <div className="tile__sub">{sub}</div> : null}
      {foot ? <div className="tile__foot">{foot}</div> : null}
    </div>
  );
}

// A horizontal bar from a zero line at the centre: positive values grow right, negative left.
// Values past ±max are clamped to the track's edge and flagged.
export function DivBar({ value, max }: { value: number | null; max: number }) {
  if (value === null || !Number.isFinite(value)) return <span className="dbar dbar--na" aria-hidden="true" />;
  const clamped = Math.min(1, Math.abs(value) / (max || 1));
  const side = value >= 0 ? 'pos' : 'neg';
  return (
    <span className="dbar" aria-hidden="true">
      <span className={`dbar__fill ${side} ${Math.abs(value) > max ? 'over' : ''}`} style={{ width: `${clamped * 50}%` }} />
    </span>
  );
}

export function Bar({ value, max, tone = 'ink' }: { value: number | null; max: number; tone?: 'ink' | 'accent' | 'signal' | 'muted' }) {
  const share = value === null || !Number.isFinite(value) || max <= 0 ? 0 : Math.max(0, Math.min(1, value / max));
  return (
    <span className={`hbar hbar--${tone}`} aria-hidden="true">
      <span style={{ width: `${share * 100}%` }} />
    </span>
  );
}

// ---------- status ----------

export const STATUS_META: Record<ConnectorHealthStatus, { label: string; rank: number }> = {
  ok: { label: '正常', rank: 0 },
  running: { label: '运行中', rank: 1 },
  partial: { label: '部分可用', rank: 2 },
  blocked: { label: '来源受限', rank: 3 },
  error: { label: '出错', rank: 4 },
  never_run: { label: '未运行', rank: 5 },
};

export function StatusIcon({ status, size = 12 }: { status: ConnectorHealthStatus; size?: number }) {
  const color = `var(--${status === 'never_run' ? 'never' : status})`;
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" style={{ color, flexShrink: 0 }}>
      {status === 'ok' ? <circle cx="6" cy="6" r="5" fill="currentColor" /> : null}
      {status === 'partial' ? (
        <>
          <circle cx="6" cy="6" r="4.4" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <path d="M6 1.6 A4.4 4.4 0 0 1 6 10.4 Z" fill="currentColor" />
        </>
      ) : null}
      {status === 'blocked' ? (
        <>
          <circle cx="6" cy="6" r="4.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M3 9 L9 3" stroke="currentColor" strokeWidth="1.4" />
        </>
      ) : null}
      {status === 'error' ? <path d="M2.5 2.5 L9.5 9.5 M9.5 2.5 L2.5 9.5" stroke="currentColor" strokeWidth="1.8" /> : null}
      {status === 'never_run' ? <circle cx="6" cy="6" r="4.4" fill="none" stroke="currentColor" strokeWidth="1.3" /> : null}
      {status === 'running' ? <circle cx="6" cy="6" r="4.4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.6" /> : null}
    </svg>
  );
}

export function StatusTag({ status }: { status: ConnectorHealthStatus }) {
  return (
    <span className={`status-tag status-tag--${status}`}>
      <StatusIcon status={status} />
      {STATUS_META[status].label}
    </span>
  );
}

// ---------- charts ----------

export function Spark({
  values,
  width = 72,
  height = 22,
  kind = 'line',
  tone = 'ink',
}: {
  values: number[];
  width?: number;
  height?: number;
  kind?: 'line' | 'bars';
  tone?: 'ink' | 'accent' | 'signal';
}) {
  if (values.length === 0) return null;
  const min = Math.min(...values, kind === 'bars' ? 0 : Infinity);
  const max = Math.max(...values, kind === 'bars' ? 0 : -Infinity);
  const span = max - min || 1;
  const y = (v: number) => height - 2 - ((v - min) / span) * (height - 4);
  const stroke = `var(--${tone === 'ink' ? 'ink-2' : tone})`;
  if (kind === 'bars') {
    const step = width / values.length;
    const zero = y(0);
    return (
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        <line x1="0" x2={width} y1={zero} y2={zero} stroke="var(--rule)" />
        {values.map((v, i) => (
          <rect
            key={i}
            x={i * step + step * 0.18}
            width={Math.max(1, step * 0.64)}
            y={Math.min(y(v), zero)}
            height={Math.max(1, Math.abs(zero - y(v)))}
            fill={v < 0 ? 'var(--signal)' : i === values.length - 1 ? stroke : 'var(--ink-4)'}
          />
        ))}
      </svg>
    );
  }
  const step = values.length > 1 ? (width - 4) / (values.length - 1) : 0;
  const points = values.map((v, i) => `${(2 + i * step).toFixed(1)},${y(v).toFixed(1)}`);
  const last = values.length - 1;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <polyline points={points.join(' ')} fill="none" stroke={stroke} strokeWidth="1.4" strokeLinejoin="round" />
      <circle cx={2 + last * step} cy={y(values[last]!)} r="2.2" fill={stroke} />
    </svg>
  );
}

export function useWidth<T extends HTMLElement>(fallback = 640): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth || fallback);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fallback]);
  return [ref, width];
}

// ---------- sheet (modal drawer on the native <dialog>) ----------

export function Sheet({
  open,
  onClose,
  label,
  className = '',
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={`sheet ${className}`}
      aria-label={label}
      onClose={onClose}
      onClick={event => {
        if (event.target === ref.current) onClose();
      }}
    >
      {open ? <div className="sheet__body">{children}</div> : null}
    </dialog>
  );
}

export function CloseButton({ onClick, label }: { onClick: () => void; label?: string }) {
  const { t } = useI18n();
  return (
    <button type="button" className="close-btn" onClick={onClick} aria-label={label ?? t('common.close')}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <path d="M2 2 L12 12 M12 2 L2 12" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    </button>
  );
}

// ---------- loading & failure ----------

export function Loading({ label, rows = 3 }: { label?: string; rows?: number }) {
  const { t } = useI18n();
  return (
    <div className="loading" role="status" aria-live="polite">
      <span className="loading__label">{label ?? t('common.loading')}</span>
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} className="loading__bar" style={{ width: `${92 - i * 17}%` }} />
      ))}
    </div>
  );
}

interface BoundaryState {
  error: Error | null;
  attempt: number;
}

export class Boundary extends Component<{ children: ReactNode; label: string; onRetry?: () => void }, BoundaryState> {
  static contextType = I18nContext;
  declare context: ContextType<typeof I18nContext>;
  state: BoundaryState = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.warn(`[${this.props.label}]`, error.message, info.componentStack?.split('\n')[1]?.trim() ?? '');
  }

  render() {
    const { error, attempt } = this.state;
    if (error) {
      const { t } = this.context;
      return (
        <div className="failure" role="alert">
          <div className="failure__head">
            <StatusIcon status="error" /> {t('common.sliceUnavailable')} · <span className="mono">{this.props.label}</span>
          </div>
          <p>{error.message}</p>
          <button type="button" className="btn" onClick={() => {
              this.props.onRetry?.();
              this.setState({ error: null, attempt: attempt + 1 });
            }}>
            {t('common.reload')}
          </button>
        </div>
      );
    }
    return <Fragment key={attempt}>{this.props.children}</Fragment>;
  }
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty__swatch" aria-hidden="true" />
      <b>{title}</b>
      {children ? <span className="muted">{children}</span> : null}
    </div>
  );
}

// Shared SVG defs (hatch pattern for "missing" marks), rendered once in the shell.
export function SvgDefs() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
      <defs>
        <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" fill="var(--paper-2)" />
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--ink-4)" strokeWidth="1.2" />
        </pattern>
        <pattern id="hatch-signal" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" fill="var(--signal-wash)" />
          <line x1="0" y1="0" x2="0" y2="6" stroke="var(--signal)" strokeWidth="1.2" />
        </pattern>
      </defs>
    </svg>
  );
}
