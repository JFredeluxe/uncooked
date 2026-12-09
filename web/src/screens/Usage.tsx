// Where the money went, and whether the backup can be trusted.
import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../api.ts';
import { Pane, useToast } from '../components/ui.tsx';
import type { Spend } from '../types.ts';

interface UsageReply {
  usage: {
    month: string;
    spent: number;
    requests: number;
    failures: number;
    estimatedRequests: number;
    byModel: { model: string; route: string; requests: number; inputTokens: number; outputTokens: number; usd: number }[];
  };
  budget: Spend;
  dailyRequestLimit: number;
  requestsToday: number;
}

const money = (usd: number): string => `$${usd.toFixed(usd > 0 && usd < 1 ? 4 : 2)}`;

/** A line under the cap field when spending is getting close to it. */
export function BudgetNotice({ spend }: { spend: Spend }) {
  if (spend.level === 'over') {
    return <p className="small note warn">You're at your cap, so Lyra has stopped using models. Raise it to keep going.</p>;
  }
  if (spend.level === 'warn' && spend.remaining != null) {
    return <p className="small note warn">Heads up: about {money(spend.remaining)} left before your cap.</p>;
  }
  return null;
}

export function Usage({ spend }: { spend: Spend }) {
  const [data, setData] = useState<UsageReply | null>(null);
  const [failed, setFailed] = useState('');

  const load = useCallback(() => {
    api<UsageReply>('GET', '/api/usage').then(setData).catch((e) => setFailed(errorText(e)));
  }, []);
  // The numbers move whenever the month's spend does.
  useEffect(load, [load, spend.spent]);

  if (failed) return <Pane><ul><li className="row muted">Couldn't load usage. {failed}</li></ul></Pane>;
  if (!data) return <Pane><ul><li className="row muted">Loading…</li></ul></Pane>;
  const { usage, requestsToday, dailyRequestLimit } = data;
  return (
    <Pane><ul>
      <li className="row">
        <span className="grow">Requests this month</span>
        <span>{usage.requests}{usage.failures ? ` (${usage.failures} failed)` : ''}</span>
      </li>
      <li className="row">
        <span className="grow">Today</span>
        <span>{requestsToday} of {dailyRequestLimit}</span>
      </li>
      {usage.byModel.slice(0, 5).map((m) => (
        <li className="row" key={`${m.route}/${m.model}`}>
          <span className="grow">{m.model}<span className="muted small"> · {m.requests}×</span></span>
          <span>{money(m.usd)}</span>
        </li>
      ))}
      {usage.estimatedRequests > 0 && (
        <li className="row small muted">
          {usage.estimatedRequests} of {usage.requests} are estimated from the model's list price. Models with no listed price show as $0.
        </li>
      )}
    </ul></Pane>
  );
}

interface BackupReply {
  enabled: boolean;
  lastSavedAt?: number | null;
  lastError?: string | null;
  lastVerified?: { at: number; ok: boolean; message: string } | null;
  restoredFrom?: string;
  legacy?: boolean | null;
}

const ago = (at: number): string => {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
};

export function BackupStatus() {
  const toast = useToast();
  const [info, setInfo] = useState<BackupReply | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    api<BackupReply>('GET', '/api/backup').then(setInfo).catch(() => setInfo(null));
  }, []);
  useEffect(load, [load]);
  if (!info) return null;
  if (!info.enabled) {
    return <p className="small muted note">This server keeps data on its own disk. Add Supabase to keep it through restarts.</p>;
  }

  const check = async () => {
    setBusy(true);
    try {
      await api('POST', '/api/backup/verify');
      toast('Backup checked. It can be restored.');
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
      load();
    }
  };

  const retire = async () => {
    setBusy(true);
    try {
      await api('POST', '/api/backup/legacy/retire', { confirm: true });
      toast('Old unlocked copy deleted');
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
      load();
    }
  };

  return (
    <Pane><ul>
      <li className="row">
        <span className="grow">Last saved</span>
        <span>{info.lastSavedAt ? ago(info.lastSavedAt) : 'not yet'}</span>
      </li>
      {info.lastError && <li className="row small warn">Last save failed: {info.lastError}</li>}
      <li className="row">
        <span className="grow">
          Test restore
          {info.lastVerified && (
            <span className={`small ${info.lastVerified.ok ? 'muted' : 'warn'}`}> · {info.lastVerified.message} ({ago(info.lastVerified.at)})</span>
          )}
        </span>
        <button className="pill" disabled={busy} onClick={check}>Check</button>
      </li>
      {info.legacy && (
        <li className="row">
          <span className="grow small">An older copy from before backups were locked is still stored. Delete it once the check above passes.</span>
          <button className="pill" disabled={busy} onClick={retire}>Delete</button>
        </li>
      )}
    </ul></Pane>
  );
}
