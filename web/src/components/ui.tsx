// Small pieces used all over the app.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Logos, Route } from '../types.ts';

/** Lyra. Her colour warms up as your deadlines close in. */
export const Orb = ({ size, heat }: { size: number; heat?: number }) => (
  <span className="orb" data-heat={heat} aria-hidden="true" style={{ width: size, height: size }} />
);

const Streak = ({ glow, line, width }: { glow: string; line: string; width: number }) => (
  <>
    <path className="glow" d={glow} stroke="url(#streak)" strokeWidth={width} />
    <path d={line} stroke="url(#streak)" strokeWidth="1.3" />
  </>
);

export function Background() {
  return (
    <div className="backdrop" aria-hidden="true">
      <span className="blob top" />
      <span className="blob bottom" />
      <svg width="0" height="0">
        <defs>
          <linearGradient id="streak" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0" stopColor="#7C3AED" stopOpacity="0" />
            <stop offset="0.6" stopColor="#A56BFF" />
            <stop offset="1" stopColor="#7C3AED" stopOpacity="0" />
          </linearGradient>
        </defs>
      </svg>
      <svg className="tall" viewBox="0 0 390 844" preserveAspectRatio="xMidYMid slice" fill="none">
        <Streak glow="M130 110C200 56 262 18 345 -10" line="M160 84C212 44 262 18 308 -2" width={22} />
        <Streak glow="M230 790C320 772 385 715 420 625" line="M248 768C320 752 374 710 408 638" width={30} />
      </svg>
      <svg className="wide" viewBox="0 0 1280 800" preserveAspectRatio="xMidYMid slice" fill="none">
        <Streak glow="M520 190C730 80 900 30 1100 -20" line="M600 140C760 70 900 30 1040 -4" width={44} />
        <Streak glow="M800 830C1060 800 1220 680 1320 480" line="M840 810C1060 780 1200 660 1290 500" width={56} />
      </svg>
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
