// Plans that change things: asked first, checked after, undone on request, honest about failure.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { Vault } from '../src/crypto.ts';
import { PlanError, Proposals, type Proposal } from '../src/proposals.ts';
import { Store } from '../src/store.ts';
import { runTool, toolDefinitions } from '../src/tools.ts';
import { GOOD_MISTRAL, GOOD_ROUTER, startFakeProvider } from './fake-provider.ts';

let dir: string;
let store: Store;
let seen: Proposal[];
let tasksChanged: number;
let proposals: Proposals;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'uncooked-plans-'));
  store = new Store(dir, new Vault(dir, 'a-secret'));
  seen = [];
  tasksChanged = 0;
  proposals = new Proposals(store, (p) => seen.push(p), () => tasksChanged++);
});
afterEach(() => {
  store.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const task = (title: string, due: string | null = null) => store.addTask({ title, due });
const titles = () => store.listTasks().map((t) => t.title).sort();
const plan = (steps: { tool: string; args: unknown }[], title = 'Tidy up') => proposals.propose({ title, steps });

describe('deleting needs a yes', () => {
  it('waits, changes nothing, and does not expire the task list under you', async () => {
    const a = task('Old thing');
    const made = plan([{ tool: 'delete_task', args: { id: a.id } }]);
    expect(made).toMatchObject({ status: 'proposed', needsApproval: true });
    expect(made.steps[0]).toMatchObject({ label: 'Delete "Old thing"', status: 'pending' });
    expect(proposals.startIfSafe(made.id)).toBe(false);
    await proposals.settled();
    expect(titles()).toEqual(['Old thing']);
  });

  it('deletes only after approval, then proves it, then can put it back exactly', async () => {
    const a = task('Parking ticket', '2027-01-02');
    const before = store.taskSnapshot(a.id);
    const made = plan([{ tool: 'delete_task', args: { id: a.id } }]);
    expect(proposals.approve(made.id).status).toBe('running');
    await proposals.settled(made.id);
    expect(proposals.get(made.id)).toMatchObject({ status: 'done', steps: [{ status: 'done', detail: 'Deleted' }] });
    expect(titles()).toEqual([]);
    expect(tasksChanged).toBeGreaterThan(0);

    expect(proposals.undo(made.id).status).toBe('undone');
    expect(store.taskSnapshot(a.id)).toEqual(before);
    expect(proposals.get(made.id)!.steps[0]!.status).toBe('undone');
    expect(() => proposals.undo(made.id)).toThrow(PlanError);
  });

  it('can be declined, and then can never be approved', async () => {
    const a = task('Keep me');
    const made = plan([{ tool: 'delete_task', args: { id: a.id } }]);
    expect(proposals.decline(made.id).status).toBe('declined');
    expect(() => proposals.approve(made.id)).toThrow(/no longer waiting/);
    await proposals.settled();
    expect(titles()).toEqual(['Keep me']);
  });

  it('cannot be approved twice, so nothing runs twice', async () => {
    const a = task('Once');
    const made = plan([{ tool: 'delete_task', args: { id: a.id } }]);
    proposals.approve(made.id);
    expect(() => proposals.approve(made.id)).toThrow(PlanError);
    await proposals.settled();
    expect(proposals.get(made.id)!.status).toBe('done');
  });

  it('lets an old request lapse after a day, so it can not be approved by accident later', () => {
    const a = task('Stale');
    const made = proposals.propose({ title: 'Delete stale', steps: [{ tool: 'delete_task', args: { id: a.id } }], now: Date.now() - 2 * 86_400_000 });
    expect(proposals.get(made.id)!.status).toBe('expired');
    expect(() => proposals.approve(made.id)).toThrow(PlanError);
    expect(titles()).toEqual(['Stale']);
  });

  it('asks about big plans even when no single step is risky', () => {
    const steps = Array.from({ length: 6 }, (_, i) => ({ tool: 'add_task', args: { title: `Thing ${i}` } }));
    expect(plan(steps).needsApproval).toBe(true);
    expect(plan([{ tool: 'add_task', args: { title: 'One' } }]).needsApproval).toBe(false);
  });
});

describe('safe plans', () => {
  it('start by themselves, run each step in order, and check each one', async () => {
    const a = task('Lab report', '2027-01-08');
    const made = plan([
      { tool: 'add_task', args: { title: 'Read chapter 3' } },
      { tool: 'update_task', args: { id: a.id, due: '2027-01-09' } },
      { tool: 'complete_task', args: { id: a.id } },
    ]);
    expect(made.needsApproval).toBe(false);
    expect(proposals.startIfSafe(made.id)).toBe(true);
    await proposals.settled(made.id);
    const done = proposals.get(made.id)!;
    expect(done.status).toBe('done');
    expect(done.steps.map((s) => s.status)).toEqual(['done', 'done', 'done']);
    expect(store.getTask(a.id)).toMatchObject({ due: '2027-01-09', done: true });
    expect(titles()).toContain('Read chapter 3');
    // Progress was announced along the way, ending in the finished plan.
    expect(seen.at(-1)!.status).toBe('done');
    expect(seen.some((p) => p.steps.some((s) => s.status === 'running'))).toBe(true);
  });

  it('undoes all of it, newest step first, back to exactly how things were', async () => {
    const a = task('Lab report', '2027-01-08');
    const before = store.taskSnapshot(a.id);
    const made = plan([
      { tool: 'add_task', args: { title: 'Read chapter 3' } },
      { tool: 'update_task', args: { id: a.id, title: 'Lab report (draft)' } },
      { tool: 'complete_task', args: { id: a.id } },
    ]);
    proposals.startIfSafe(made.id);
    await proposals.settled(made.id);
    proposals.undo(made.id);
    expect(titles()).toEqual(['Lab report']);
    expect(store.taskSnapshot(a.id)).toEqual(before);
  });

  it('brings a repeating task back without leaving its next copy behind', async () => {
    const a = store.addTask({ title: 'Trash day', due: '2027-01-05T08:00:00-05:00', repeat: 'weekly' });
    const made = plan([{ tool: 'complete_task', args: { id: a.id } }]);
    proposals.startIfSafe(made.id);
    await proposals.settled(made.id);
    expect(store.listTasks().filter((t) => t.title === 'Trash day')).toHaveLength(2);
    proposals.undo(made.id);
    expect(store.listTasks().filter((t) => t.title === 'Trash day')).toHaveLength(1);
    expect(store.getTask(a.id)!.done).toBe(false);
  });

  it('does not add a task that is already there, and says so', async () => {
    task('Email Prof Nguyen');
    const made = plan([{ tool: 'add_task', args: { title: 'Email Prof Nguyen' } }]);
    proposals.startIfSafe(made.id);
    await proposals.settled(made.id);
    expect(proposals.get(made.id)!.steps[0]).toMatchObject({ status: 'done', detail: 'It was already on the list' });
    expect(titles()).toEqual(['Email Prof Nguyen']);
    // Undoing a step that added nothing must not delete the task that was already there.
    proposals.undo(made.id);
    expect(titles()).toEqual(['Email Prof Nguyen']);
  });
});

describe('when something goes wrong', () => {
  it('refuses a plan that does not make sense, in words the model can fix', () => {
    const a = task('Real');
    expect(() => plan([])).toThrow(/at least one step/);
    expect(() => plan([{ tool: 'delete_everything', args: {} }])).toThrow(/no step called "delete_everything"/);
    expect(() => plan([{ tool: 'delete_task', args: { id: randomUUID() } }])).toThrow(/Step 1.*no task with that id/);
    expect(() => plan([{ tool: 'add_task', args: {} }])).toThrow(/Step 1/);
    expect(() => plan([{ tool: 'add_task', args: { title: 'x', repeat: 'weekly' } }])).toThrow(/needs a due date/);
    expect(() => plan([{ tool: 'delete_task', args: { id: a.id } }, { tool: 'delete_task', args: { id: a.id } }])).toThrow(/more than once/);
    expect(() => plan(Array.from({ length: 21 }, () => ({ tool: 'add_task', args: { title: 'x' } })))).toThrow(/at most 20/);
    expect(proposals.list()).toEqual([]);
  });

  it('puts everything back and reports the failure when a step cannot be done', async () => {
    const a = task('First');
    const b = task('Second');
    const made = plan([
      { tool: 'update_task', args: { id: a.id, title: 'First (changed)' } },
      { tool: 'delete_task', args: { id: b.id } },
    ]);
    // Someone else gets there first, so the second step can't be done.
    store.deleteTask(b.id);
    proposals.approve(made.id);
    await proposals.settled(made.id);
    const result = proposals.get(made.id)!;
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/Step 2.*failed.*put back/);
    expect(result.steps.map((s) => s.status)).toEqual(['undone', 'failed']);
    expect(titles()).toEqual(['First']);
  });

  it('does not call a step done unless it checks out afterwards', async () => {
    const a = task('Stubborn');
    const made = plan([{ tool: 'update_task', args: { id: a.id, title: 'Renamed' } }]);
    // The change quietly doesn't stick (a stand-in for a service that ignores the request).
    const real = store.updateTask.bind(store);
    store.updateTask = () => store.getTask(a.id);
    proposals.approve(made.id);
    await proposals.settled(made.id);
    store.updateTask = real;
    const result = proposals.get(made.id)!;
    expect(result.status).toBe('failed');
    expect(result.steps[0]!.error).toMatch(/could not confirm/);
    expect(titles()).toEqual(['Stubborn']);
  });

  it('can be cancelled part way: what was done stays, the rest is skipped, and it can be undone', async () => {
    const steps = Array.from({ length: 4 }, (_, i) => ({ tool: 'add_task', args: { title: `Step ${i}` } }));
    const made = plan(steps);
    proposals.approve(made.id);
    // Let the first step finish, then ask to stop.
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    proposals.cancel(made.id);
    await proposals.settled(made.id);
    const result = proposals.get(made.id)!;
    expect(result.status).toBe('cancelled');
    const states = result.steps.map((s) => s.status);
    expect(states).toContain('skipped');
    expect(states.filter((s) => s === 'done').length).toBe(store.listTasks().length);
    proposals.undo(made.id);
    expect(store.listTasks()).toEqual([]);
  });

  it('cancels a plan that is still waiting, and says so when there is nothing to cancel', async () => {
    const a = task('Keep');
    const made = plan([{ tool: 'delete_task', args: { id: a.id } }]);
    expect(proposals.cancel(made.id).status).toBe('declined');
    expect(() => proposals.cancel(made.id)).toThrow(/already finished/);
    expect(() => proposals.cancel(randomUUID())).toThrow(/No such plan/);
  });

  it('says what really happened when the server restarted part way', () => {
    const a = task('Half done');
    const made = plan([{ tool: 'add_task', args: { title: 'Step 1' } }, { tool: 'delete_task', args: { id: a.id } }]);
    // A crash: the first step ran and was saved, the second never did.
    store.db.prepare("UPDATE proposals SET status = 'running' WHERE id = ?").run(made.id);
    const row = store.db.prepare('SELECT steps FROM proposals WHERE id = ?').get(made.id) as { steps: string };
    const steps = JSON.parse(row.steps);
    const created = store.addTask({ title: 'Step 1' });
    steps[0].status = 'done';
    steps[0].undo = { created: created.id };
    steps[1].status = 'running';
    store.db.prepare('UPDATE proposals SET steps = ? WHERE id = ?').run(JSON.stringify(steps), made.id);

    const fresh = new Proposals(store);
    expect(fresh.recover()).toBe(1);
    const result = fresh.get(made.id)!;
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/restarted.*1 of 2 steps were done/);
    expect(result.steps.map((s) => s.status)).toEqual(['done', 'failed']);
    expect(titles()).toEqual(['Half done', 'Step 1']);
    // What did happen can still be taken back.
    fresh.undo(made.id);
    expect(titles()).toEqual(['Half done']);
  });

  it('limits how many plans can pile up waiting', () => {
    for (let i = 0; i < 10; i++) plan([{ tool: 'delete_task', args: { id: task(`t${i}`).id } }]);
    expect(() => plan([{ tool: 'delete_task', args: { id: task('one more').id } }])).toThrow(/Too many plans/);
  });

  it('can forget a note and bring it back', async () => {
    store.memories.add({ text: 'Likes tea' });
    const id = store.memories.list()[0]!.id;
    const made = plan([{ tool: 'forget_memory', args: { id } }]);
    proposals.startIfSafe(made.id);
    await proposals.settled(made.id);
    expect(store.memories.list()).toEqual([]);
    proposals.undo(made.id);
    expect(store.memories.list().map((m) => m.text)).toEqual(['Likes tea']);
  });
});

describe('what Lyra can do', () => {
  it('is offered the tool, and a deleting plan comes back as waiting, never as done', () => {
    expect(toolDefinitions().map((d) => d.function.name)).toContain('propose_plan');
    const a = task('Parking ticket');
    const out = runTool(store, 'propose_plan', JSON.stringify({ title: 'Remove the ticket', steps: [{ tool: 'delete_task', args: { id: a.id } }] }), { proposals, messageId: 'm1' });
    expect(out.result).toMatchObject({ ok: true, status: 'waiting_for_approval' });
    expect(JSON.stringify(out.result)).toContain('Nothing has changed yet');
    expect(out.action).toMatchObject({ type: 'plan', title: 'Remove the ticket' });
    expect(titles()).toEqual(['Parking ticket']);
    expect(proposals.list()[0]).toMatchObject({ source: 'lyra', messageId: 'm1' });
  });

  it('hears about a bad plan so it can fix it, and is told not to claim success for a running one', async () => {
    const bad = runTool(store, 'propose_plan', JSON.stringify({ title: 'Oops plan', steps: [{ tool: 'delete_task', args: { id: 'nope' } }] }), { proposals });
    expect(bad.result).toMatchObject({ error: expect.stringContaining('no task with that id') });
    const ok = runTool(store, 'propose_plan', JSON.stringify({ title: 'Add a thing', steps: [{ tool: 'add_task', args: { title: 'Thing' } }] }), { proposals });
    expect(ok.result).toMatchObject({ status: 'running', note: expect.stringContaining('Do not say it is finished') });
    await proposals.settled();
    expect(titles()).toEqual(['Thing']);
  });

  it('has no way to run steps without a Proposals engine', () => {
    const out = runTool(store, 'propose_plan', JSON.stringify({ title: 'No engine', steps: [{ tool: 'add_task', args: { title: 'x' } }] }));
    expect(out.result).toMatchObject({ error: expect.stringContaining('not available') });
  });
});

describe('through the app', () => {
  let provider: Awaited<ReturnType<typeof startFakeProvider>>;
  let built: Awaited<ReturnType<typeof buildApp>>;
  let cookie: string;
  let appDir: string;
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
    built.app.inject({ method, url, payload: payload as object, headers: { cookie } });

  beforeEach(async () => {
    provider = await startFakeProvider();
    appDir = mkdtempSync(path.join(tmpdir(), 'uncooked-plans-app-'));
    built = await buildApp({
      ...loadConfig({}), dataDir: appDir, webDir: path.join(appDir, 'no-web'),
      mistralBaseUrl: provider.mistralBaseUrl, openrouterBaseUrl: provider.openrouterBaseUrl,
    });
    const { code } = built.store.createPairCode(60_000);
    const paired = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'phone' } });
    cookie = `${paired.cookies[0]!.name}=${paired.cookies[0]!.value}`;
    await call('POST', '/api/tasks', { title: 'Old chore', clientId: randomUUID() });
  });
  afterEach(async () => {
    await built.app.close();
    await provider.close();
    rmSync(appDir, { recursive: true, force: true });
  });

  it('shows what is waiting, and only a signed-in device can answer', async () => {
    const id = built.store.listTasks()[0]!.id;
    const made = built.proposals.propose({ title: 'Remove old chore', steps: [{ tool: 'delete_task', args: { id } }] });
    expect((await call('GET', '/api/state')).json().proposals).toMatchObject([{ id: made.id, status: 'proposed' }]);
    expect((await built.app.inject({ method: 'POST', url: `/api/proposals/${made.id}/approve` })).statusCode).toBe(401);
    expect(built.store.listTasks()).toHaveLength(1);

    const approved = await call('POST', `/api/proposals/${made.id}/approve`);
    expect(approved.statusCode).toBe(200);
    await built.proposals.settled(made.id);
    expect(built.store.listTasks()).toHaveLength(0);
    expect((await call('POST', `/api/proposals/${made.id}/approve`)).statusCode).toBe(409);
    expect((await call('POST', `/api/proposals/${made.id}/undo`)).json().proposal.status).toBe('undone');
    expect(built.store.listTasks()).toHaveLength(1);
    expect((await call('POST', `/api/proposals/${made.id}/undo`)).statusCode).toBe(409);
    expect((await call('GET', '/api/proposals')).json().proposals).toHaveLength(1);
  });

  it('keeps the undo notes on the server', async () => {
    const id = built.store.listTasks()[0]!.id;
    const made = built.proposals.propose({ title: 'Remove old chore', steps: [{ tool: 'delete_task', args: { id } }] });
    built.proposals.approve(made.id);
    await built.proposals.settled(made.id);
    expect((await call('GET', '/api/proposals')).body).not.toContain('"undo"');
  });

  it('announces progress to every device as it happens', async () => {
    const events: { type: string; proposal?: Proposal }[] = [];
    const socket = await built.app.injectWS('/api/ws', { headers: { cookie } });
    socket.on('message', (raw: Buffer) => events.push(JSON.parse(raw.toString())));
    const id = built.store.listTasks()[0]!.id;
    const made = built.proposals.propose({ title: 'Remove old chore', steps: [{ tool: 'delete_task', args: { id } }] });
    built.proposals.approve(made.id);
    await built.proposals.settled(made.id);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const states = events.filter((e) => e.type === 'proposal').map((e) => e.proposal!.status);
    expect(states[0]).toBe('proposed');
    expect(states.at(-1)).toBe('done');
    expect(events.some((e) => e.type === 'tasks')).toBe(true);
    socket.terminate();
  });

  it('works end to end from a chat: Lyra asks, nothing is deleted until the tap, then it is verified', async () => {
    await call('PUT', '/api/keys/mistral', { key: GOOD_MISTRAL });
    await call('PUT', '/api/keys/openrouter', { key: GOOD_ROUTER });
    await call('POST', '/api/messages', { text: 'please delete my old chore', images: [], clientId: randomUUID(), timeZone: 'UTC' });
    while (built.engine.busy) await built.engine.idle();
    // She has asked, and nothing has been deleted.
    expect(built.store.listTasks()).toHaveLength(1);
    const state = (await call('GET', '/api/state')).json();
    expect(state.proposals).toMatchObject([{ title: 'Delete old chore', status: 'proposed', source: 'lyra', needsApproval: true }]);
    const reply = state.messages.at(-1);
    expect(reply.actions).toMatchObject([{ type: 'plan', taskId: state.proposals[0].id }]);
    expect(reply.text).not.toMatch(/deleted it|all done/i);

    await call('POST', `/api/proposals/${state.proposals[0].id}/approve`);
    await built.proposals.settled();
    expect(built.store.listTasks()).toHaveLength(0);
    expect((await call('GET', '/api/state')).json().proposals[0].status).toBe('done');
  });
});
