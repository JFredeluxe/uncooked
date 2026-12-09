// Which Vault documents belong to a class. Study material and syllabus scans only ever use these.
import { useEffect, useState } from 'react';
import { api, errorText } from '../../api.ts';
import { Pane, useToast } from '../../components/ui.tsx';
import type { ClassDetail } from './shared.ts';

export interface VaultDoc {
  id: string;
  name: string;
  category: string;
  status: 'ready' | 'no_text';
  note: string;
}

export function useVaultDocs(revision: number): VaultDoc[] {
  const [docs, setDocs] = useState<VaultDoc[]>([]);
  useEffect(() => {
    api<{ docs: VaultDoc[] }>('GET', '/api/vault').then((r) => setDocs(r.docs), () => {});
  }, [revision]);
  return docs;
}

export function Files({ detail, docs }: { detail: ClassDetail; docs: VaultDoc[] }) {
  const toast = useToast();
  const mine = new Set(detail.class.docIds);

  const toggle = async (id: string, on: boolean) => {
    const next = new Set(mine);
    if (on) next.add(id);
    else next.delete(id);
    try {
      await api('PUT', `/api/school/classes/${detail.class.id}/docs`, { docIds: [...next] });
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <section>
      <Pane>
        <ul aria-label="Files for this class">
          {docs.length === 0 && <li className="row small muted">Your Vault is empty. Add a syllabus or notes under You, then Vault, and they show up here.</li>}
          {docs.map((d) => (
            <li key={d.id} className="row">
              <label className="grow">
                <input type="checkbox" checked={mine.has(d.id)} onChange={(e) => void toggle(d.id, e.target.checked)} aria-label={`Use ${d.name} for this class`} />
                {d.name}
                <span className="small muted block">{d.category}{d.status === 'no_text' ? ' · no readable text, so it can only be found by name' : ''}</span>
              </label>
            </li>
          ))}
        </ul>
      </Pane>
      <p className="small muted note">Files stay in your Vault. Attaching one just tells School which files to read for this class.</p>
    </section>
  );
}
