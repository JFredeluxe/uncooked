// A plan from Lyra: what she wants to change, a yes or no, then live progress and an undo.
import { api, errorText } from '../api.ts';
import type { Proposal } from '../types.ts';
import { Icon } from '../icons.tsx';
import { useToast } from './ui.tsx';

const MARK: Record<Proposal['steps'][number]['status'], string> = {
  pending: 'Waiting', running: 'Working', done: 'Done', failed: 'Failed', skipped: 'Skipped', undone: 'Put back',
};

const HEADLINE: Record<Proposal['status'], string> = {
  proposed: 'Waiting for your OK',
  running: 'Working on it',
  done: 'Done and checked',
  failed: 'Did not finish',
  cancelled: 'Stopped',
  declined: 'You said no',
  undone: 'Put back',
  expired: 'No longer needed',
};

export function PlanCard({ proposal, fallbackTitle }: { proposal: Proposal | undefined; fallbackTitle: string }) {
  const toast = useToast();
  if (!proposal) {
    return (
      <div className="plan faded">
        <strong>{fallbackTitle}</strong>
        <span className="small muted">This plan is no longer available.</span>
      </div>
    );
  }
  const act = (verb: 'approve' | 'decline' | 'cancel' | 'undo') => () =>
    void api('POST', `/api/proposals/${proposal.id}/${verb}`).catch((e) => toast(errorText(e)));
  const canUndo = ['done', 'cancelled', 'failed'].includes(proposal.status) && proposal.steps.some((s) => s.status === 'done');
  const quiet = ['declined', 'expired', 'undone'].includes(proposal.status);

  return (
    <div className={quiet ? 'plan faded' : 'plan'} data-status={proposal.status}>
      <div className="plan-head">
        <span className="card-icon"><Icon name="check" size={20} /></span>
        <span className="card-text">
          <strong>{proposal.title}</strong>
          <span className="muted small">{HEADLINE[proposal.status]}</span>
        </span>
      </div>
      {proposal.reason && <p className="small muted plan-reason">{proposal.reason}</p>}
      <ol className="plan-steps">
        {proposal.steps.map((step, index) => (
          <li key={index} data-status={step.status}>
            <span className="plan-step-label">{step.label}</span>
            <span className="plan-step-state small muted">{MARK[step.status]}</span>
          </li>
        ))}
      </ol>
      {proposal.error && <p className="small plan-error" role="alert">{proposal.error}</p>}
      <div className="plan-actions">
        {proposal.status === 'proposed' && (
          <>
            <button type="button" className="mini-button" onClick={act('decline')}>No</button>
            <button type="button" className="mini-button primary" onClick={act('approve')}>Approve</button>
          </>
        )}
        {proposal.status === 'running' && <button type="button" className="mini-button" onClick={act('cancel')}>Stop</button>}
        {canUndo && <button type="button" className="mini-button" onClick={act('undo')}>Undo</button>}
      </div>
    </div>
  );
}
