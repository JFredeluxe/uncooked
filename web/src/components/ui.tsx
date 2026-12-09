// Small pieces used all over the app.
import { Glass, Sheet } from '@onlymoein/liquidglass';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Logos, Route } from '../types.ts';

// Lyra is a real constellation: bright Vega, with a small slanted box under it.
const STARS: [number, number, number][] = [
  [63, 17, 6.2], [81, 27, 3], [57, 40, 3.4], [38, 49, 3.2], [24, 83, 3.8], [44, 75, 3.4],
];
const THREADS = 'M63 17L81 27 57 40 63 17M57 40L38 49 24 83 44 75 57 40';

export function Constellation({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      <path d={THREADS} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" opacity="0.55" />
      {STARS.map(([x, y, r], index) => <circle key={index} className="star" cx={x} cy={y} r={r} fill="currentColor" />)}
    </svg>
  );
}

/** Lyra's picture. It warms up as your deadlines close in. */
export const LyraMark = ({ size, heat }: { size: number; heat?: number }) => (
  <span className="mark" data-heat={heat} aria-hidden="true" style={{ width: size, height: size }}>
    <Constellation />
  </span>
);

/** The sky behind the glass. Its colours run hotter the more cooked you are. */
export function Sky({ heat = 0 }: { heat?: number }) {
  return (
    // Firefox can only bend what is marked as the backdrop.
    <div className="sky" data-heat={heat} data-liquidglass-backdrop="" aria-hidden="true">
      <i className="cloud one" />
      <i className="cloud two" />
      <i className="cloud three" />
      <i className="ribbon" />
      <Constellation className="sky-lyra" />
    </div>
  );
}

export const LogosContext = createContext<Logos>({ mistral: null, openrouter: null });

const ROUTE_NAMES: Record<Route, string> = { mistral: 'Mistral', openrouter: 'OpenRouter' };

/** Which key a model runs on. Uses the official logo file when one is installed. */
export function RouteBadge({ route }: { route: Route }) {
  const logo = useContext(LogosContext)[route];
  const label = `${ROUTE_NAMES[route]} key`;
  if (logo) return <img className="badge logo" src={logo} alt={label} />;
  return (
    <span className={`badge ${route}`} role="img" aria-label={label}>
      {route === 'mistral' ? 'M' : 'OR'}
    </span>
  );
}

/** One pane of glass holding a few rows. */
export const Pane = ({ className, children }: { className?: string; children: ReactNode }) => (
  <Glass className={className ? `pane ${className}` : 'pane'}>{children}</Glass>
);

/** A sheet of glass that rises from the bottom. */
export function BottomSheet({ open, onClose, label, tall, className, children }: {
  open: boolean; onClose: () => void; label: string; tall?: boolean; className?: string; children: ReactNode;
}) {
  // What's inside stays until the sheet has slid away.
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) return setMounted(true);
    const timer = window.setTimeout(() => setMounted(false), 450);
    return () => window.clearTimeout(timer);
  }, [open]);
  // The library gets stuck open if it is closed within its first few frames (a
  // quick back press on a slow phone), so such a close waits until it has started.
  const [shown, setShown] = useState(open);
  const started = useRef(true);
  const wanted = useRef(open);
  wanted.current = open;
  useEffect(() => {
    if (open) setShown(true);
    else if (started.current) setShown(false);
  }, [open]);
  useEffect(() => {
    if (!shown) return;
    started.current = false;
    let left = 5;
    let frame = requestAnimationFrame(function wait() {
      if (--left > 0) {
        frame = requestAnimationFrame(wait);
        return;
      }
      started.current = true;
      if (!wanted.current) setShown(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [shown]);
  const latest = useRef(onClose);
  latest.current = onClose;
  // Closed from outside (an older Android app's back button does this).
  useEffect(() => {
    if (!open) return;
    const closed = (event: Event) => {
      if ((event.target as Element).classList?.contains('uc-sheet')) latest.current();
    };
    document.addEventListener('close', closed, true);
    return () => document.removeEventListener('close', closed, true);
  }, [open]);

  return (
    <Sheet
      open={shown} onOpenChange={(next) => !next && latest.current()} detents={tall ? ['large'] : ['medium', 'large']}
      aria-label={label} className="uc-sheet"
    >
      {mounted ? <div className={className ? `sheet-body ${className}` : 'sheet-body'}>{children}</div> : null}
    </Sheet>
  );
}

/** Native <dialog>: traps focus, closes on Escape and on Android's back button. */
export function Modal({ open, onClose, label, className, children }: {
  open: boolean; onClose: () => void; label: string; className: string; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      dialog.focus(); // not the first text box, which would pop a phone keyboard
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref} className={className} aria-label={label} tabIndex={-1}
      onClose={() => open && onClose()}
      onClick={(event) => event.target === ref.current && onClose()}
    >
      {open ? children : null}
    </dialog>
  );
}

/** Asks for a second tap before doing something that can't be undone. */
export function ConfirmButton({ onConfirm, confirm, className, label, children }: {
  onConfirm: () => void; confirm: string; className: string; label?: string; children: ReactNode;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(timer);
  }, [armed]);
  return (
    <button
      type="button" className={armed ? `${className} armed` : className} aria-label={armed ? confirm : label}
      onClick={() => {
        if (armed) onConfirm();
        setArmed(!armed);
      }}
    >
      {armed ? confirm : children}
    </button>
  );
}

type Toast = (text: string) => void;
export const ToastContext = createContext<Toast>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const show = useCallback<Toast>((next) => {
    setText(next);
    // Re-showing the popover lifts it above any open dialog.
    ref.current?.hidePopover?.();
    ref.current?.showPopover?.();
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => ref.current?.hidePopover?.(), 4500);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div ref={ref} className="toast" popover="manual" role="status">{text}</div>
    </ToastContext.Provider>
  );
}
