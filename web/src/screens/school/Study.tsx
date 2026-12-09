// Practising: flashcards that come back when you need them, study guides and calm exam plans.
// All of it is made from the files you attach to the class, and shows where each thing came from.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from '../../api.ts';
import { ConfirmButton, Pane, useToast } from '../../components/ui.tsx';
import { dayName } from '../../format.ts';
import {
  gap, guideSections, type ClassDetail, type Grade, type Plan, type QuizCard, type Session,
} from './shared.ts';

const BUTTONS: { grade: Grade; label: string }[] = [
  { grade: 'again', label: 'Again' },
  { grade: 'hard', label: 'Hard' },
  { grade: 'good', label: 'Good' },
  { grade: 'easy', label: 'Easy' },
];

/** One sitting: a short, adaptive set. A card you miss comes round once more before you finish. */
function Review({ classId, onClose }: { classId: string; onClose: () => void }) {
  const toast = useToast();
  const [deck, setDeck] = useState<QuizCard[] | null>(null);
  const [session, setSession] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [shown, setShown] = useState(false);
  const [retried, setRetried] = useState<Set<string>>(new Set());
  const [summary, setSummary] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  // Said once on mount, so a new toast or callback identity must not start a second session.
  const latest = useRef({ toast, onClose });
  latest.current = { toast, onClose };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const quiz = await api<{ cards: QuizCard[] }>('GET', `/api/school/classes/${classId}/quiz?count=10`);
        const started = await api<{ session: { id: string } }>('POST', `/api/school/classes/${classId}/sessions`, { kind: 'quiz' });
        if (cancelled) return;
        setDeck(quiz.cards);
        setTotal(quiz.cards.length);
        setSession(started.session.id);
      } catch (error) {
        latest.current.toast(errorText(error));
        latest.current.onClose();
      }
    })();
    return () => { cancelled = true; };
  }, [classId]);

  const finish = useCallback(async () => {
    if (!session) return onClose();
    try {
      const done = await api<{ session: Session }>('POST', `/api/school/sessions/${session}/finish`);
      setSummary(done.session.summary);
    } catch (error) {
      toast(errorText(error));
      onClose();
    }
  }, [session, onClose, toast]);

  if (summary !== null) {
    return (
      <Pane className="school-review">
        <p role="status" className="school-answer">{summary}</p>
        <div className="space-actions school-pad"><button type="button" className="pill" onClick={onClose}>Done</button></div>
      </Pane>
    );
  }
  if (!deck) return <Pane><p className="row small muted">Getting your cards…</p></Pane>;
  if (deck.length === 0) {
    return (
      <Pane className="school-review">
        <p className="school-answer">Nothing is due, and nothing is shaky. Come back tomorrow, or make more cards from your notes.</p>
        <div className="space-actions school-pad"><button type="button" className="pill" onClick={() => void finish()}>Close</button></div>
      </Pane>
    );
  }
  const card = deck[at];
  if (!card) {
    void finish();
    return <Pane><p className="row small muted">Wrapping up…</p></Pane>;
  }

  const answer = async (grade: Grade) => {
    try {
      await api('POST', `/api/school/cards/${card.id}/review`, { grade, sessionId: session });
    } catch (error) {
      return toast(errorText(error));
    }
    // A missed card gets one more go before the end.
    if (grade === 'again' && !retried.has(card.id)) {
      setRetried(new Set(retried).add(card.id));
      setDeck([...deck, card]);
    }
    setShown(false);
    setAt(at + 1);
  };

  return (
    <Pane className="school-review">
      <p className="small muted school-note" aria-live="polite">Card {Math.min(at + 1, deck.length)} of {Math.max(deck.length, total)}</p>
      <div className="school-card" aria-label="Flashcard">
        <p className="school-front">{card.front}</p>
        {shown && (
          <>
            <hr />
            <p className="school-back">{card.back}</p>
            {card.source && <p className="small muted">From {card.source}</p>}
          </>
        )}
      </div>
      {!shown ? (
        <div className="space-actions school-pad">
          <button type="button" className="pill" onClick={() => setShown(true)}>Show answer</button>
          <button type="button" className="pill quiet" onClick={() => void finish()}>Stop for now</button>
        </div>
      ) : (
        <div className="school-grades" role="group" aria-label="How did that go?">
          {BUTTONS.map((b) => (
            <button key={b.grade} type="button" className="pill" onClick={() => void answer(b.grade)}>
              {b.label}<span className="small muted block">{b.grade === 'again' ? 'soon' : gap(card.next[b.grade])}</span>
            </button>
          ))}
        </div>
      )}
    </Pane>
  );
}

function Plans({ classId }: { classId: string }) {
  const toast = useToast();
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    api<{ plans: Plan[] }>('GET', `/api/school/plan?classId=${classId}`).then((r) => setPlans(r.plans), () => setPlans([]));
  }, [classId]);
  if (!plans || plans.length === 0) return <p className="small muted school-note">When an exam or quiz is coming in the next month, a gentle study plan for it shows up here.</p>;
  return (
    <ul aria-label="Study plans">
      {plans.map(({ item, blocks }) => (
        <li key={item.id} className="school-item">
          <div className="row">
            <button type="button" className="space-name grow" aria-expanded={open === item.id} onClick={() => setOpen(open === item.id ? null : item.id)}>
              <strong>{item.title}</strong>
              <span className="small muted block">{blocks.filter((b) => b.kind !== 'rest').length} short sessions before {item.due ? dayName(new Date(`${item.due}T12:00:00`)) : 'it'}</span>
            </button>
          </div>
          {open === item.id && (
            <div className="space-editor">
              <ol className="school-plan">
                {blocks.map((b) => (
                  <li key={b.date} className={b.kind === 'rest' ? 'muted' : undefined}>
                    <span>{dayName(new Date(`${b.date}T12:00:00`))}</span> {b.title}{b.minutes ? `, ${b.minutes} min` : ''}
                  </li>
                ))}
              </ol>
              <div className="space-actions">
                <button
                  type="button" className="pill"
                  onClick={() => void api<{ added: number }>('POST', '/api/school/plan/apply', { itemId: item.id }).then((r) => toast(r.added ? `Added ${r.added} to your list` : 'Those are already on your list'), (e) => toast(errorText(e)))}
                >
                  Add these to my list
                </button>
              </div>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export function Study({ detail, reviewing, onReview }: { detail: ClassDetail; reviewing: boolean; onReview: (on: boolean) => void }) {
  const toast = useToast();
  const [topic, setTopic] = useState('');
  const [count, setCount] = useState(10);
  const [busy, setBusy] = useState<'cards' | 'guide' | null>(null);
  const [openGuide, setOpenGuide] = useState<string | null>(null);
  const { cards: progress } = detail.class;
  const hasFiles = detail.class.docIds.length > 0;
  const classId = detail.class.id;

  const close = useCallback(() => onReview(false), [onReview]);
  if (reviewing) return <Review classId={classId} onClose={close} />;

  const make = async (what: 'cards' | 'guide') => {
    setBusy(what);
    try {
      const body = { topic: topic.trim() || undefined, ...(what === 'cards' ? { count } : {}) };
      if (what === 'cards') {
        const r = await api<{ added: unknown[]; skipped: number; dropped: number }>('POST', `/api/school/classes/${classId}/cards/generate`, body);
        toast(`Added ${r.added.length} card${r.added.length === 1 ? '' : 's'}${r.dropped ? `. ${r.dropped} left out because they couldn't be tied to your files` : ''}${r.skipped ? `. ${r.skipped} you already had` : ''}`);
      } else {
        const r = await api<{ dropped: number }>('POST', `/api/school/classes/${classId}/guides/generate`, body);
        toast(`Study guide ready${r.dropped ? `. ${r.dropped} point${r.dropped === 1 ? '' : 's'} left out because they couldn't be tied to your files` : ''}`);
      }
    } catch (error) {
      toast(errorText(error));
    }
    setBusy(null);
  };

  return (
    <>
      <section>
        <Pane>
          <div className="school-grade">
            <strong className="school-big" aria-label={`${progress.due} cards due`}>{progress.due}</strong>
            <span className="small muted block">
              {progress.total === 0 ? 'No flashcards yet. Make some from your files below.' : `due today, of ${progress.total} card${progress.total === 1 ? '' : 's'}`}
            </span>
            {progress.total > 0 && (
              <span className="small muted block">{progress.fresh} new · {progress.learning} learning · {progress.mature} well known</span>
            )}
            {detail.class.studiedThisWeek > 0 && <span className="small muted block">You studied {detail.class.studiedThisWeek} time{detail.class.studiedThisWeek === 1 ? '' : 's'} this week.</span>}
          </div>
          <div className="space-actions school-pad">
            <button type="button" className="pill" disabled={progress.total === 0} onClick={() => onReview(true)}>
              {progress.due > 0 ? 'Start practising' : 'Practise the shaky ones'}
            </button>
          </div>
        </Pane>
      </section>

      <section>
        <h3 className="school-h">Make study material</h3>
        <Pane>
          {!hasFiles ? (
            <p className="row small muted">Attach your notes or syllabus under Files first. Everything here is made from them, and only them.</p>
          ) : (
            <div className="space-editor">
              <label className="field">
                A topic, if you want one
                <input className="field-input" value={topic} maxLength={120} onChange={(e) => setTopic(e.target.value)} placeholder="Supply and demand" aria-label="Topic" />
              </label>
              <label className="field">
                How many cards
                <select className="field-input" value={count} onChange={(e) => setCount(Number(e.target.value))} aria-label="How many cards">
                  {[5, 10, 15, 20].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <div className="space-actions">
                <button type="button" className="pill" disabled={busy !== null} onClick={() => void make('cards')}>{busy === 'cards' ? 'Reading your files…' : 'Make flashcards'}</button>
                <button type="button" className="pill" disabled={busy !== null} onClick={() => void make('guide')}>{busy === 'guide' ? 'Reading your files…' : 'Write a study guide'}</button>
              </div>
              <p className="small muted">Each card and point has to quote your files. Anything that can't is dropped. This uses your own model key, a few cents at most.</p>
            </div>
          )}
        </Pane>
      </section>

      {detail.guides.length > 0 && (
        <section>
          <h3 className="school-h">Study guides</h3>
          <Pane>
            <ul aria-label="Study guides">
              {detail.guides.map((g) => (
                <li key={g.id} className="school-item">
                  <div className="row">
                    <button type="button" className="space-name grow" aria-expanded={openGuide === g.id} onClick={() => setOpenGuide(openGuide === g.id ? null : g.id)}>
                      <strong>{g.title}</strong>
                      <span className="small muted block">From {g.sources.join(', ')}</span>
                    </button>
                  </div>
                  {openGuide === g.id && (
                    <div className="space-editor school-guide">
                      {guideSections(g.body).map((s) => (
                        <div key={s.heading}>
                          <h4>{s.heading}</h4>
                          <ul>{s.points.map((p, i) => <li key={i} className="small">{p}</li>)}</ul>
                        </div>
                      ))}
                      <div className="space-actions">
                        <ConfirmButton className="pill danger" label={`Delete ${g.title}`} confirm="Tap again to delete" onConfirm={() => api('DELETE', `/api/school/guides/${g.id}`).catch((e) => toast(errorText(e)))}>Delete</ConfirmButton>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Pane>
        </section>
      )}

      <section>
        <h3 className="school-h">Getting ready for exams</h3>
        <Pane><Plans classId={classId} /></Pane>
      </section>

      {detail.cards.length > 0 && (
        <section>
          <h3 className="school-h">Your cards</h3>
          <Pane>
            <ul aria-label="Your cards">
              {detail.cards.slice(0, 100).map((c) => (
                <li key={c.id} className="row">
                  <span className="grow">{c.front}<span className="small muted block">{c.source ? `From ${c.source}` : 'Made by you'}</span></span>
                  <ConfirmButton className="pill quiet" label={`Delete card ${c.front}`} confirm="Delete?" onConfirm={() => api('DELETE', `/api/school/cards/${c.id}`).catch((e) => toast(errorText(e)))}>Delete</ConfirmButton>
                </li>
              ))}
            </ul>
          </Pane>
          <AddCard classId={classId} />
        </section>
      )}
      {detail.cards.length === 0 && <section><AddCard classId={classId} /></section>}

      {detail.sessions.length > 0 && (
        <section>
          <h3 className="school-h">Recent sessions</h3>
          <Pane>
            <ul aria-label="Recent sessions">
              {detail.sessions.map((s) => (
                <li key={s.id} className="row"><span className="grow small">{s.summary}<span className="muted block">{new Date(s.startedAt).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</span></span></li>
              ))}
            </ul>
          </Pane>
        </section>
      )}
    </>
  );
}

function AddCard({ classId }: { classId: string }) {
  const toast = useToast();
  const [front, setFront] = useState('');
  const [back, setBack] = useState('');
  return (
    <form
      className="space-editor school-addcard" aria-label="Add your own card"
      onSubmit={(event) => {
        event.preventDefault();
        void api('POST', `/api/school/classes/${classId}/cards`, { front, back }).then(() => { setFront(''); setBack(''); }, (e) => toast(errorText(e)));
      }}
    >
      <label className="field">Your own card, front<input className="field-input" value={front} maxLength={300} onChange={(e) => setFront(e.target.value)} aria-label="Front of your own card" /></label>
      <label className="field">Back<input className="field-input" value={back} maxLength={600} onChange={(e) => setBack(e.target.value)} aria-label="Back of your own card" /></label>
      <div className="space-actions"><button className="pill" disabled={!front.trim() || !back.trim()}>Add card</button></div>
    </form>
  );
}
