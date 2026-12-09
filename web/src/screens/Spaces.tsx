// Make, rename, reorder, archive and delete spaces. Lives under You, then Lyra.
import { Switch } from '@onlymoein/liquidglass';
import { useState, type FormEvent } from 'react';
import { SPACE_TEMPLATES } from '../../../server/src/spaces.ts';
import { api, errorText } from '../api.ts';
import { ConfirmButton, Pane, useToast } from '../components/ui.tsx';
import { Icon } from '../icons.tsx';
import type { Space } from '../types.ts';

function Editor({ space }: { space: Space }) {
  const toast = useToast();
  const [name, setName] = useState(space.name);
  const [instructions, setInstructions] = useState(space.instructions);
  const fail = (error: unknown) => toast(errorText(error));
  const dirty = name.trim() !== space.name || instructions.trim() !== space.instructions;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('PATCH', `/api/spaces/${space.id}`, { name, instructions });
      toast('Saved');
    } catch (error) {
      fail(error);
    }
  };

  return (
    <form className="space-editor" onSubmit={save}>
      <label className="field">
        Name
        <input className="field-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} aria-label={`Name of ${space.name}`} />
      </label>
      <label className="field">
        What Lyra should know in this space
        <textarea
          className="field-input" rows={4} value={instructions} maxLength={1500}
          onChange={(e) => setInstructions(e.target.value)} aria-label={`Instructions for ${space.name}`}
          placeholder="For example: keep replies short, or quiz me instead of giving answers."
        />
      </label>
      <div className="row">
        <span className="grow">
          Share with other spaces
          <span className="small muted block">Lyra can use these tasks and notes while you are in another space.</span>
        </span>
        <Switch
          checked={space.shared} aria-label={`Share ${space.name} with other spaces`}
          onCheckedChange={(shared) => void api('PATCH', `/api/spaces/${space.id}`, { shared }).catch(fail)}
        />
      </div>
      <div className="space-actions">
        <button className="pill" disabled={!dirty || !name.trim()}>Save</button>
        <button type="button" className="pill" onClick={() => void api('POST', `/api/spaces/${space.id}/archive`).catch(fail)}>Archive</button>
        <ConfirmButton
          className="pill danger" label={`Delete ${space.name}, keeping its tasks`} confirm="Tap again: tasks stay, with no space"
          onConfirm={() => api('DELETE', `/api/spaces/${space.id}`).catch(fail)}
        >
          Delete
        </ConfirmButton>
        <ConfirmButton
          className="pill danger" label={`Delete ${space.name} and everything in it`} confirm="Tap again to delete its tasks too"
          onConfirm={() => api('DELETE', `/api/spaces/${space.id}?items=delete`).catch(fail)}
        >
          Delete with tasks
        </ConfirmButton>
      </div>
    </form>
  );
}

function Create() {
  const toast = useToast();
  const [template, setTemplate] = useState('');
  const [name, setName] = useState('');
  const picked = SPACE_TEMPLATES.find((t) => t.id === template);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('POST', '/api/spaces', { ...(template ? { template } : {}), ...(name.trim() ? { name } : {}) });
      setName('');
      setTemplate('');
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <form className="space-create" onSubmit={create}>
      <label className="small muted" htmlFor="space-template">Start from</label>
      <select id="space-template" className="field-input" value={template} onChange={(e) => setTemplate(e.target.value)}>
        <option value="">A blank space</option>
        {SPACE_TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}: {t.blurb}</option>)}
      </select>
      <div className="pair">
        <input
          className="field-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40}
          placeholder={picked ? picked.name : 'Name'} aria-label="New space name"
        />
        <button className="pill" disabled={!picked && !name.trim()}>Add space</button>
      </div>
    </form>
  );
}

export function SpacesManager({ spaces }: { spaces: Space[] }) {
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const live = spaces.filter((s) => s.archivedAt === null);
  const archived = spaces.filter((s) => s.archivedAt !== null);
  const fail = (error: unknown) => toast(errorText(error));

  const move = (index: number, by: -1 | 1) => {
    const ids = live.map((s) => s.id);
    const target = index + by;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target]!, ids[index]!];
    void api('PUT', '/api/spaces/order', { ids }).catch(fail);
  };

  return (
    <>
      <Pane><ul>
        {live.length === 0 && (
          <li className="row small muted">Spaces keep School, Work and Home apart. Make one below.</li>
        )}
        {live.map((space, index) => (
          <li key={space.id} className="space-item">
            <div className="row">
              <button
                type="button" className="space-name" aria-expanded={open === space.id}
                onClick={() => setOpen(open === space.id ? null : space.id)}
              >
                <strong>{space.name}</strong>
                {space.shared && <span className="small muted"> shared</span>}
              </button>
              <button type="button" className="quiet-button up" aria-label={`Move ${space.name} up`} disabled={index === 0} onClick={() => move(index, -1)}>
                <Icon name="down" size={16} />
              </button>
              <button type="button" className="quiet-button" aria-label={`Move ${space.name} down`} disabled={index === live.length - 1} onClick={() => move(index, 1)}>
                <Icon name="down" size={16} />
              </button>
            </div>
            {open === space.id && <Editor space={space} />}
          </li>
        ))}
        <li className="row"><Create /></li>
      </ul></Pane>
      {archived.length > 0 && (
        <>
          <h3 className="small muted note">Archived (hidden everywhere, nothing deleted)</h3>
          <Pane><ul>
            {archived.map((space) => (
              <li key={space.id} className="row">
                <span className="grow">{space.name}</span>
                <button type="button" className="pill" onClick={() => void api('POST', `/api/spaces/${space.id}/restore`).catch(fail)}>
                  Restore
                </button>
              </li>
            ))}
          </ul></Pane>
        </>
      )}
    </>
  );
}
