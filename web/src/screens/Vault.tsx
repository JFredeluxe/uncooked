// Vault: your documents, searchable, kept on your own server. Lives under You, then Vault.
import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { visibleIn } from '../../../server/src/spaces.ts';
import { api, ApiError, errorText } from '../api.ts';
import { ConfirmButton, Pane, useToast } from '../components/ui.tsx';
import type { Space } from '../types.ts';

type Kind = 'pdf' | 'docx' | 'txt' | 'md' | 'image';

interface Doc {
  id: string;
  name: string;
  kind: Kind;
  bytes: number;
  pages: number | null;
  status: 'ready' | 'no_text';
  note: string;
  warnings: string[];
  category: string;
  tags: string[];
  spaceId: string | null;
  createdAt: number;
}

interface Hit {
  docId: string;
  label: string;
  text: string;
}

interface State {
  docs: Doc[];
  usage: { count: number; bytes: number; limit: number; ceiling: number; fileMax: number };
  canReadPdf: boolean;
  categories: string[];
}

const KINDS: Record<Kind, string> = { pdf: 'PDF', docx: 'Word', txt: 'Text', md: 'Markdown', image: 'Image' };
const MB = 1024 * 1024;

export const bytesLabel = (bytes: number): string =>
  bytes >= MB ? `${(bytes / MB).toFixed(bytes >= 10 * MB ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** The few words around the first match, so a result shows why it matched. */
export function around(text: string, query: string, size = 220): string {
  const flat = text.replace(/\s+/g, ' ');
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
  const at = Math.max(0, ...words.map((w) => flat.toLowerCase().indexOf(w)).filter((i) => i >= 0).slice(0, 1));
  const start = Math.max(0, at - 60);
  return `${start > 0 ? '…' : ''}${flat.slice(start, start + size)}${start + size < flat.length ? '…' : ''}`;
}

function Row({ doc, spaces, open, onOpen }: { doc: Doc; spaces: Space[]; open: boolean; onOpen: () => void }) {
  const toast = useToast();
  const [preview, setPreview] = useState<string | null>(null);
  const [name, setName] = useState(doc.name);
  const [category, setCategory] = useState(doc.category);
  const [tags, setTags] = useState(doc.tags.join(', '));
  const fail = (error: unknown) => toast(errorText(error));

  useEffect(() => {
    if (!open) return;
    api<{ preview: string }>('GET', `/api/vault/${doc.id}`).then((d) => setPreview(d.preview), () => setPreview(''));
  }, [open, doc.id]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('PATCH', `/api/vault/${doc.id}`, { name, category, tags: tags.split(',') });
      toast('Saved');
    } catch (error) {
      fail(error);
    }
  };

  return (
    <li className="vault-item">
      <button type="button" className="space-name" aria-expanded={open} onClick={onOpen}>
        <strong>{doc.name}</strong>
        <span className="small muted block">
          {KINDS[doc.kind]}{doc.pages ? `, ${doc.pages} pages` : ''} · {bytesLabel(doc.bytes)} · {doc.category}
          {doc.tags.length > 0 && ` · ${doc.tags.map((t) => `#${t}`).join(' ')}`}
        </span>
        {doc.status === 'no_text' && <span className="small muted block">{doc.note}</span>}
        {doc.warnings.length > 0 && (
          <span className="small block vault-warning">
            This file has text that tries to give Lyra orders. She treats it as information only.
          </span>
        )}
      </button>
      {open && (
        <div className="vault-detail">
          {doc.kind === 'image' ? (
            <img className="vault-image" src={`/api/vault/${doc.id}/file`} alt={doc.name} loading="lazy" />
          ) : (
            preview !== null && <pre className="vault-preview" aria-label={`Start of ${doc.name}`}>{preview || 'No text to show.'}</pre>
          )}
          <form className="space-editor" onSubmit={save}>
            <label className="field">
              Name
              <input className="field-input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} aria-label={`Name of ${doc.name}`} />
            </label>
            <label className="field">
              Category
              <input className="field-input" value={category} maxLength={30} list="vault-categories" onChange={(e) => setCategory(e.target.value)} aria-label={`Category of ${doc.name}`} />
            </label>
            <label className="field">
              Tags, separated by commas
              <input className="field-input" value={tags} onChange={(e) => setTags(e.target.value)} aria-label={`Tags of ${doc.name}`} />
            </label>
            <label className="field">
              Space
              <select
                className="field-input" value={doc.spaceId ?? ''} aria-label={`Space of ${doc.name}`}
                onChange={(e) => void api('PATCH', `/api/vault/${doc.id}`, { spaceId: e.target.value || null }).catch(fail)}
              >
                <option value="">Everywhere</option>
                {spaces.filter((s) => s.archivedAt === null).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            <div className="space-actions">
              <button className="pill">Save</button>
              <a className="pill" href={`/api/vault/${doc.id}/file`} download={doc.name}>Download</a>
              <ConfirmButton
                className="pill danger" label={`Delete ${doc.name}`} confirm="Tap again to delete the file"
                onConfirm={() => api('DELETE', `/api/vault/${doc.id}`).catch(fail)}
              >
                Delete
              </ConfirmButton>
            </div>
          </form>
        </div>
      )}
    </li>
  );
}

export function VaultManager({ revision, spaces, activeSpace }: { revision: number; spaces: Space[]; activeSpace: string | null }) {
  const toast = useToast();
  const [state, setState] = useState<State | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [found, setFound] = useState<{ hits: Hit[]; docs: Doc[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    api<State>('GET', '/api/vault').then(setState).catch(() => {});
  }, []);
  useEffect(load, [load, revision]);

  // Search as you type, a moment after you stop.
  useEffect(() => {
    if (!query.trim()) return setFound(null);
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ q: query, ...(category ? { category } : {}) });
      api<{ hits: Hit[]; docs: Doc[] }>('GET', `/api/vault/search?${params}`).then(setFound, () => setFound(null));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query, category, revision]);

  const upload = async (files: File[]) => {
    setBusy(true);
    for (const file of files) {
      try {
        const result = await api<{ doc: Doc; duplicate: boolean }>(
          'POST', `/api/vault?name=${encodeURIComponent(file.name)}`, new Blob([file], { type: 'application/octet-stream' }),
        );
        toast(result.duplicate ? `${result.doc.name} is already in your Vault` : `Added ${result.doc.name}`);
      } catch (error) {
        toast(`${file.name}: ${error instanceof ApiError ? error.message : 'could not be added'}`);
      }
    }
    setBusy(false);
    if (input.current) input.current.value = '';
  };

  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    void upload([...event.dataTransfer.files]);
  };

  if (!state) return <Pane><p className="row small muted">Loading…</p></Pane>;
  const docs = state.docs.filter((d) => visibleIn(activeSpace, spaces, d.spaceId) && (!category || d.category === category));
  const used = state.usage.limit ? Math.min(1, state.usage.bytes / state.usage.limit) : 0;
  const limits = [10, 50, 100, 200, 500, 1000].filter((mb) => mb * MB <= state.usage.ceiling);
  const limitMb = Math.round(state.usage.limit / MB);
  const categories = [...new Set([...state.categories, ...state.docs.map((d) => d.category)])];
  const nothing = found && found.hits.length === 0 && found.docs.length === 0;

  return (
    <>
      <Pane>
        <div
          className="vault-drop" data-over={over || undefined}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}
        >
          <input
            ref={input} id="vault-files" className="visually-hidden" type="file" multiple
            accept=".pdf,.docx,.txt,.md,.markdown,image/png,image/jpeg,image/webp,image/gif"
            onChange={(e) => void upload([...(e.target.files ?? [])])}
          />
          <label htmlFor="vault-files" className="pill" aria-disabled={busy}>{busy ? 'Adding…' : 'Add files'}</label>
          <p className="small muted">PDF, Word, text, Markdown and images, up to {bytesLabel(state.usage.fileMax)} each. You can drop them here.</p>
        </div>
        <div className="vault-usage">
          <span className="small">{bytesLabel(state.usage.bytes)} of {bytesLabel(state.usage.limit)}, {state.usage.count} {state.usage.count === 1 ? 'file' : 'files'}</span>
          <span className="track" role="progressbar" aria-label="Vault storage used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)}>
            <i style={{ width: `${used * 100}%` }} />
          </span>
          <label className="small muted">
            Storage limit{' '}
            <select
              value={limitMb} aria-label="Storage limit"
              onChange={(e) => void api('PUT', '/api/vault/limit', { mb: Number(e.target.value) }).catch((error) => toast(errorText(error)))}
            >
              {[...new Set([...limits, limitMb])].sort((a, b) => a - b).map((mb) => <option key={mb} value={mb}>{mb >= 1000 ? `${mb / 1000} GB` : `${mb} MB`}</option>)}
            </select>
          </label>
        </div>
        {!state.canReadPdf && (
          <p className="small muted vault-note">PDF text search is not set up on this server yet. PDFs are still saved, and you can find them by name and tag.</p>
        )}
      </Pane>

      <datalist id="vault-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
      <div className="vault-search">
        <input
          className="field-input" type="search" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="Search your files" aria-label="Search your files"
        />
        <select className="field-input" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>

      {found ? (
        <Pane>
          <ul aria-label="Search results">
            {nothing && <li className="row small muted">Nothing matches "{query}".</li>}
            {found.docs.map((doc) => <li key={`d${doc.id}`} className="row"><span className="grow"><strong>{doc.name}</strong><span className="small muted block">{doc.category}, matched by name or tag</span></span></li>)}
            {found.hits.map((hit, i) => (
              <li key={`${hit.docId}${i}`} className="vault-hit">
                <strong className="small">{hit.label}</strong>
                <span className="small block">{around(hit.text, query)}</span>
              </li>
            ))}
          </ul>
        </Pane>
      ) : (
        <Pane><ul>
          {docs.length === 0 && (
            <li className="row small muted">
              {state.docs.length === 0 ? 'Nothing here yet. Add a syllabus, your notes or a reading and Lyra can look things up in them.' : 'Nothing in this space or category.'}
            </li>
          )}
          {docs.map((doc) => <Row key={doc.id} doc={doc} spaces={spaces} open={open === doc.id} onOpen={() => setOpen(open === doc.id ? null : doc.id)} />)}
        </ul></Pane>
      )}
    </>
  );
}
