// Switch between School, Work, Home and so on. Hidden until you have made a space.
import { api, errorText } from '../api.ts';
import type { Space } from '../types.ts';
import { useToast } from './ui.tsx';

export function SpaceBar({ spaces, active }: { spaces: Space[]; active: string | null }) {
  const toast = useToast();
  const shown = spaces.filter((s) => s.archivedAt === null);
  if (shown.length === 0) return null;
  const pick = (id: string | null) =>
    void api('PUT', '/api/spaces/active', { id }).catch((error) => toast(errorText(error)));
  return (
    <div className="space-bar" role="group" aria-label="Spaces">
      <button type="button" aria-pressed={active === null} onClick={() => pick(null)}>All</button>
      {shown.map((space) => (
        <button type="button" key={space.id} aria-pressed={active === space.id} onClick={() => pick(space.id)}>
          {space.name}
        </button>
      ))}
    </div>
  );
}
