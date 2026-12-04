// A "?" button that explains one term. Hover previews it, click or Enter pins it, Escape or a
// click elsewhere closes it. The popover is fixed-positioned and clamped to the viewport.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n/index.tsx';

const EDGE = 12;
const MAX_WIDTH = 288;

export function TermTip({ term, children }: { term: string; children: ReactNode }) {
  const { t } = useI18n();
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLSpanElement>(null);
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const open = pinned || hovered;

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const button = buttonRef.current;
      if (!button) return;
      const rect = button.getBoundingClientRect();
      const width = Math.min(MAX_WIDTH, window.innerWidth - EDGE * 2);
      const left = Math.max(EDGE, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - EDGE));
      const height = popRef.current?.offsetHeight ?? 0;
      const below = rect.bottom + 8;
      const above = rect.top - 8 - height;
      setPos({ top: below + height > window.innerHeight - EDGE && above > EDGE ? above : below, left, width });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!pinned) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPinned(false);
        buttonRef.current?.focus();
      }
    };
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!buttonRef.current?.contains(target) && !popRef.current?.contains(target)) setPinned(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [pinned]);

  return (
    <span className="term-tip" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <button
        ref={buttonRef}
        type="button"
        className="term-tip__btn"
        aria-label={t('tip.about', { term })}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={() => setPinned(p => !p)}
        onBlur={() => setHovered(false)}
      >
        ?
      </button>
      {open ? (
        <span
          ref={popRef}
          id={id}
          role="tooltip"
          className="term-tip__pop"
          style={pos ? { top: pos.top, left: pos.left, width: pos.width } : { top: 0, left: 0, visibility: 'hidden' }}
        >
          <b className="term-tip__term">{term}</b>
          {children}
        </span>
      ) : null}
    </span>
  );
}
