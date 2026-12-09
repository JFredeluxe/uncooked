// The command palette: Ctrl+K (or ⌘K) from anywhere, type a few letters, press Enter.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { rank } from '../../../server/src/palette.ts';
import { Modal } from './ui.tsx';

export interface Command {
  id: string;
  label: string;
  /** Where it takes you or what it belongs to, shown quietly on the right. */
  hint?: string;
  /** The key combination that does the same thing, if there is one. */
  keys?: string;
  keywords?: string;
  group?: string;
  run: () => void;
}

export function Palette({ open, onClose, commands }: { open: boolean; onClose: () => void; commands: Command[] }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const base = useId();
  const found = useMemo(() => rank(query, commands), [query, commands]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    // After the dialog has opened, so the cursor is already in the box.
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const choose = (command: Command | undefined) => {
    if (!command) return;
    onClose();
    // Let the palette finish closing before something else opens on top of it.
    window.setTimeout(command.run, 0);
  };

  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((n) => Math.min(n + 1, found.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((n) => Math.max(n - 1, 0));
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      choose(found[active]);
    }
  };

  return (
    <Modal open={open} onClose={onClose} label="Search and commands" className="palette">
      <input
        ref={input} className="palette-input" type="text" role="combobox" autoComplete="off" spellCheck={false}
        placeholder="Go to, or do something…" aria-label="Search and commands"
        aria-expanded aria-controls={`${base}-list`} aria-activedescendant={found[active] ? `${base}-${active}` : undefined}
        value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={onKey}
      />
      <ul ref={list} id={`${base}-list`} className="palette-list" role="listbox" aria-label="Results">
        {found.map((command, index) => (
          <li
            key={command.id} id={`${base}-${index}`} role="option" aria-selected={index === active}
            onMouseMove={() => active !== index && setActive(index)} onClick={() => choose(command)}
          >
            <span className="palette-label">{command.label}</span>
            <span className="palette-side small muted">
              {command.hint}
              {command.keys && <kbd>{command.keys}</kbd>}
            </span>
          </li>
        ))}
      </ul>
      <p className="palette-empty small muted" role="status" aria-live="polite">
        {found.length === 0 ? 'Nothing matches that.' : ''}
      </p>
    </Modal>
  );
}

/** Whether a key press should be left alone because the person is typing. */
export function typingIn(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  return element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName);
}
