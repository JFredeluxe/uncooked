// Calls that are over: who rang whom, how long it lasted, what was said, and a
// summary Lyra writes only when you ask for one. Lives under You, then Lyra, then Calls.
import { useCallback, useEffect, useState } from 'react';
import type { Line } from '../../../server/src/call-history.ts';
import type { CallRecord } from '../../../server/src/types.ts';
import { api, errorText } from '../api.ts';
import { ConfirmButton, Pane, useToast } from '../components/ui.tsx';
import { clock, dueLabel } from '../format.ts';

interface Entry {
  call: CallRecord;
  seconds: number | null;
  lines: number;
}

const clockTime = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

function title(call: CallRecord): string {
  if (call.outgoing) return 'You called Lyra';
  if (call.kind === 'daily') return call.status === 'answered' ? 'Daily rundown' : call.status === 'declined' ? 'Daily rundown, declined' : 'Daily rundown, not picked up';
  if (call.kind === 'focus') return call.status === 'answered' ? 'Lock-in check-in' : 'Lock-in check-in, not picked up';
  const about = call.reason ? ` about ${call.reason}` : '';
  if (call.status === 'answered') return `Lyra called${about}`;
  return `${call.status === 'declined' ? 'Declined' : 'Missed'}: Lyra called${about}`;
}

function when(call: CallRecord): string {
  return dueLabel(new Date(call.startedAt ?? call.at).toISOString());
}

function Transcript({ id, summary, canSummarise, onChanged }: { id: string; summary: string; canSummarise: boolean; onChanged: () => void }) {
  const toast = useToast();
  const [lines, setLines] = useState<Line[] | null>(null);
  const [writing, setWriting] = useState(false);

  useEffect(() => {
    let current = true;
    api<{ transcript: Line[] }>('GET', `/api/calls/${id}`).then(
      (r) => current && setLines(r.transcript),
      (error) => current && toast(errorText(error)),
    );
    return () => {
      current = false;
    };
  }, [id, toast]);

  const summarise = async () => {
    setWriting(true);
    try {
      await api('POST', `/api/calls/${id}/summary`);
      onChanged();
    } catch (error) {
      toast(errorText(error));
    } finally {
      setWriting(false);
    }
  };

  return (
    <div className="call-detail">
      {summary && <p className="call-summary">{summary}</p>}
      {canSummarise && (
        <button type="button" className="pill" onClick={summarise} disabled={writing}>
          {writing ? 'Writing…' : summary ? 'Write it again' : 'Summarise'}
        </button>
      )}
      {lines === null ? (
        <p className="small muted">Loading…</p>
      ) : lines.length === 0 ? (
        <p className="small muted">Nothing was said on this call.</p>
      ) : (
        <ol className="call-lines" aria-label="What was said">
          {lines.map((line, index) => (
            <li key={index} className={line.who}>
              <span className="small muted">{line.who === 'you' ? 'You' : 'Lyra'}, {clock(new Date(line.at))}</span>
              <span>{line.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Row({ entry, open, onToggle, onChanged }: { entry: Entry; open: boolean; onToggle: () => void; onChanged: () => void }) {
  const toast = useToast();
  const { call, seconds, lines } = entry;
  const remove = () =>
    api('DELETE', `/api/calls/${call.id}/record`).then(onChanged, (error) => toast(errorText(error)));
  const detail = [when(call), seconds !== null ? clockTime(seconds) : null].filter(Boolean).join(', ');
  return (
    <li className="call-entry">
      <div className="row">
        <button type="button" className="call-head grow" aria-expanded={open} onClick={onToggle}>
          {title(call)}
          <span className="small muted block">{detail}</span>
          {call.note && <span className="small muted block">{call.note}</span>}
        </button>
        <ConfirmButton className="pill quiet" label={`Remove from history: ${title(call)}`} confirm="Remove?" onConfirm={remove}>
          Remove
        </ConfirmButton>
      </div>
      {open && <Transcript id={call.id} summary={call.summary} canSummarise={lines > 0} onChanged={onChanged} />}
    </li>
  );
}

export function CallHistory({ revision }: { revision: number }) {
  const toast = useToast();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(
    () => api<{ calls: Entry[] }>('GET', '/api/calls/history').then((r) => setEntries(r.calls), () => {}),
    [],
  );
  useEffect(() => void load(), [load, revision]);

  const clear = () =>
    api('DELETE', '/api/calls/history').then(
      () => {
        setOpen(null);
        return load();
      },
      (error) => toast(errorText(error)),
    );

  return (
    <Pane><ul>
      {entries?.length === 0 && <li className="row muted">No calls yet. When you and Lyra talk, it shows up here.</li>}
      {entries === null && <li className="row muted">Loading…</li>}
      {entries?.map((entry) => (
        <Row
          key={entry.call.id} entry={entry} open={open === entry.call.id}
          onToggle={() => setOpen(open === entry.call.id ? null : entry.call.id)} onChanged={() => void load()}
        />
      ))}
      {entries && entries.length > 0 && (
        <li className="row">
          <span className="grow small muted">Removing a call leaves the chat as it is.</span>
          <ConfirmButton className="pill quiet" label="Clear call history" confirm="Clear all?" onConfirm={() => void clear()}>
            Clear history
          </ConfirmButton>
        </li>
      )}
    </ul></Pane>
  );
}
