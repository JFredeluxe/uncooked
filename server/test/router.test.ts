// Auto model picking: opt-in, cheaper only, and never guessing about price or ability.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { fromMistralList, fromOpenRouterList } from '../src/catalog.ts';
import { loadConfig } from '../src/config.ts';
import { chooseModel, estimateTokens, looksHard, type Need, type RouterSettings } from '../src/router.ts';
import type { Model } from '../src/types.ts';
import { GOOD_MISTRAL, GOOD_ROUTER, startFakeProvider } from './fake-provider.ts';

const model = (id: string, patch: Partial<Model> = {}): Model => ({
  key: `openrouter:${id}`, id, route: 'openrouter', group: 'Other', name: id,
  input: 1, output: 1, vision: true, tools: true, context: 100_000, ...patch,
});

const EASY: Need = { vision: false, tools: true, tokens: 2_000, hard: false };
const auto = (...pool: Model[]): RouterSettings => ({ mode: 'auto', pool: pool.map((m) => m.key) });
const never = () => false;

const pick = (over: Partial<Parameters<typeof chooseModel>[0]> & { models: Model[]; selected: Model | null; settings: RouterSettings }) =>
  chooseModel({ need: EASY, level: 'ok', failing: never, ...over });

describe('the auto router (pure rules)', () => {
  const big = model('big', { input: 5, output: 15 });
  const small = model('small', { input: 0.1, output: 0.2 });
  const mid = model('mid', { input: 1, output: 2 });
  const all = [big, small, mid];

  it('does nothing unless the owner turned it on', () => {
    expect(pick({ models: all, selected: big, settings: { mode: 'manual', pool: [small.key] } })).toEqual({ model: big, note: null });
    expect(pick({ models: all, selected: big, settings: { mode: 'auto', pool: [] } })).toEqual({ model: big, note: null });
  });

  it('takes the cheapest pool model on an easy turn, and says so', () => {
    const picked = pick({ models: all, selected: big, settings: auto(small, mid) });
    expect(picked?.model).toBe(small);
    expect(picked?.note).toMatch(/easy one/i);
  });

  it('keeps the owner\'s own pick for a hard turn', () => {
    expect(pick({ models: all, selected: big, settings: auto(small), need: { ...EASY, hard: true } })).toEqual({ model: big, note: null });
  });

  it('only ever picks from the pool', () => {
    const picked = pick({ models: all, selected: big, settings: auto(mid) });
    expect(picked?.model).toBe(mid); // small is cheaper but was never allowed
  });

  it('never picks something that costs more than the owner\'s choice', () => {
    expect(pick({ models: all, selected: small, settings: auto(mid, big) })).toEqual({ model: small, note: null });
  });

  it('cannot rank a model whose price is unknown, so it is never picked', () => {
    const mystery = model('mystery', { input: null, output: null });
    expect(pick({ models: [big, mystery], selected: big, settings: auto(mystery) })).toEqual({ model: big, note: null });
  });

  it('never picks a hand-typed model, whose abilities nobody reported', () => {
    const typed = model('typed', { input: 0, output: 0, custom: true });
    expect(pick({ models: [big, typed], selected: big, settings: auto(typed) })).toEqual({ model: big, note: null });
  });

  it('needs tools, since Lyra acts through them', () => {
    const noTools = model('no-tools', { input: 0.01, output: 0.01, tools: false });
    expect(pick({ models: [big, noTools], selected: big, settings: auto(noTools) })?.model).toBe(big);
  });

  it('skips pool models that cannot see photos when a photo is waiting', () => {
    const blind = model('blind', { input: 0.01, output: 0.01, vision: false });
    const sighted = model('sighted', { input: 0.5, output: 0.5 });
    const need = { ...EASY, vision: true, hard: true };
    expect(pick({ models: [big, blind, sighted], selected: big, settings: auto(blind, sighted), need })?.model).toBe(big);
    // If the owner's pick can't see photos, a sighted pool model steps in and the note says why.
    const swapped = pick({ models: [blind, sighted], selected: blind, settings: auto(blind, sighted), need });
    expect(swapped?.model).toBe(sighted);
    expect(swapped?.note).toMatch(/can't see photos/);
  });

  it('steps in with the closest-priced pool model when the owner\'s pick is struggling', () => {
    const picked = pick({
      models: all, selected: big, settings: auto(small, mid),
      failing: (m) => m.key === big.key,
    });
    expect(picked?.model).toBe(mid); // big costs 20, mid 3, small 0.3
    expect(picked?.note).toMatch(/was having trouble/);
  });

  it('routes around a pool model that keeps failing', () => {
    const picked = pick({ models: all, selected: big, settings: auto(small, mid), failing: (m) => m.key === small.key });
    expect(picked?.model).toBe(mid);
  });

  it('lets the normal error show when nothing safe can step in', () => {
    const picked = pick({ models: [big], selected: big, settings: auto(small), failing: (m) => m.key === big.key });
    expect(picked).toEqual({ model: big, note: null });
  });

  it('only trusts a context window a provider reported', () => {
    const tight = model('tight', { input: 0.01, output: 0.01, context: 4_000 });
    const unknown = model('unknown', { input: 0.02, output: 0.02, context: null });
    const bigAsk = { ...EASY, tokens: 6_000 };
    // 6k tokens does not fit 80% of a 4k window.
    expect(pick({ models: [big, tight], selected: big, settings: auto(tight), need: bigAsk })?.model).toBe(big);
    // An unreported window is only trusted for small requests.
    expect(pick({ models: [big, unknown], selected: big, settings: auto(unknown), need: { ...EASY, tokens: 12_000 } })?.model).toBe(big);
    expect(pick({ models: [big, unknown], selected: big, settings: auto(unknown), need: EASY })?.model).toBe(unknown);
  });

  it('takes the saving even on a hard turn once the budget is getting tight', () => {
    const picked = pick({ models: all, selected: big, settings: auto(small), need: { ...EASY, hard: true }, level: 'warn' });
    expect(picked?.model).toBe(small);
    expect(picked?.note).toMatch(/budget/i);
  });

  it('says nothing when the owner\'s pick already is the cheapest option', () => {
    expect(pick({ models: all, selected: small, settings: auto(small, mid) })).toEqual({ model: small, note: null });
  });

  it('knows an easy ask from a hard one', () => {
    expect(looksHard('what\'s due tomorrow')).toBe(false);
    expect(looksHard('remind me to call mom at 5')).toBe(false);
    expect(looksHard('explain how mitosis works')).toBe(true);
    expect(looksHard('help me write an essay on the cold war')).toBe(true);
    expect(looksHard('a'.repeat(600))).toBe(true);
    expect(looksHard('```js\nfoo()\n```')).toBe(true);
    expect(looksHard('what? when? where?')).toBe(true);
  });

  it('keeps a normal full-history turn inside the window assumed when none is reported', () => {
    expect(estimateTokens(24_000, 0)).toBeLessThanOrEqual(8_000);
    expect(estimateTokens(1_000, 3)).toBeGreaterThan(estimateTokens(1_000, 0));
  });
});

describe('context windows come from the provider, never from a guess', () => {
  it('reads them from the lists, and leaves them empty when absent', () => {
    const mistral = fromMistralList([
      { id: 'mistral-small-latest', max_context_length: 131_072, capabilities: { completion_chat: true, function_calling: true } },
      { id: 'ministral-3b-latest', capabilities: { completion_chat: true, function_calling: true } },
    ]);
    expect(mistral.find((m) => m.id === 'mistral-small-latest')?.context).toBe(131_072);
    expect(mistral.find((m) => m.id === 'ministral-3b-latest')?.context).toBeNull();

    const openrouter = fromOpenRouterList([
      { id: 'openai/gpt-6-luna', context_length: 400_000, architecture: { output_modalities: ['text'] } },
      { id: 'google/gemini-4-neon', context_length: -1, architecture: { output_modalities: ['text'] } },
      { id: 'anthropic/claude-haiku-5.5', architecture: { output_modalities: ['text'] } },
    ]);
    expect(openrouter.map((m) => m.context)).toEqual([400_000, null, null]);
  });
});

describe('the auto router in the real app', () => {
  let provider: Awaited<ReturnType<typeof startFakeProvider>>;
  let dataDir: string;
  let built: Awaited<ReturnType<typeof buildApp>>;
  let cookie: string;

  const call = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown) =>
    built.app.inject({ method, url, payload: payload as object, headers: { cookie } });
  const send = (text: string) => call('POST', '/api/messages', { text, images: [], clientId: randomUUID(), timeZone: 'America/New_York' });
  const settle = async () => {
    while (built.engine.busy) await built.engine.idle();
  };
  const lastReply = () => built.store.recentMessages(5).findLast((m) => m.role === 'assistant')!;
  const lastModelUsed = () => provider.seen.at(-1)!.body.model;

  const FLASH = 'openrouter:z-ai/glm-5.3-flash'; // $0.12 per 1M combined
  const MINISTRAL = 'mistral:ministral-3b-latest'; // $0.20 combined, no photos

  beforeEach(async () => {
    provider = await startFakeProvider();
    dataDir = mkdtempSync(path.join(tmpdir(), 'uncooked-router-'));
    built = await buildApp({
      ...loadConfig({}), dataDir, webDir: path.join(dataDir, 'no-web'),
      mistralBaseUrl: provider.mistralBaseUrl, openrouterBaseUrl: provider.openrouterBaseUrl,
    });
    const { code } = built.store.createPairCode(60_000);
    const paired = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'phone' } });
    cookie = `${paired.cookies[0]!.name}=${paired.cookies[0]!.value}`;
    await call('PUT', '/api/keys/mistral', { key: GOOD_MISTRAL });
    await call('PUT', '/api/keys/openrouter', { key: GOOD_ROUTER });
  });

  afterEach(async () => {
    await built.app.close();
    await provider.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('is off by default: the chosen model answers, no note', async () => {
    expect((await call('GET', '/api/models')).json().router).toEqual({ mode: 'manual', pool: [] });
    await send('hi');
    await settle();
    expect(lastModelUsed()).toBe('mistral-small-latest');
    expect(lastReply().routeNote).toBeNull();
  });

  it('uses a cheaper pool model for an easy text, shows why, and keeps the owner\'s pick for a hard one', async () => {
    const saved = await call('PUT', '/api/router', { mode: 'auto', pool: [FLASH, MINISTRAL] });
    expect(saved.json()).toEqual({ mode: 'auto', pool: [FLASH, MINISTRAL] });

    await send('hi');
    await settle();
    expect(lastModelUsed()).toBe('z-ai/glm-5.3-flash');
    expect(lastReply()).toMatchObject({ model: 'GLM 5.3 Flash', routeNote: expect.stringMatching(/^Auto: easy one/) });

    await send('explain how photosynthesis works');
    await settle();
    expect(lastModelUsed()).toBe('mistral-small-latest');
    expect(lastReply().routeNote).toBeNull();
  });

  it('records the real cost under the model that was actually used', async () => {
    await call('PUT', '/api/router', { mode: 'auto', pool: [FLASH] });
    await send('hi');
    await settle();
    const { usage } = (await call('GET', '/api/usage')).json();
    expect(usage.byModel).toEqual([expect.objectContaining({ model: 'z-ai/glm-5.3-flash', requests: 1 })]);
  });

  it('skips a pool model that has been failing', async () => {
    await call('PUT', '/api/router', { mode: 'auto', pool: [FLASH, MINISTRAL] });
    for (let i = 0; i < 2; i++) built.store.recordUsage({ kind: 'chat', route: 'openrouter', model: 'z-ai/glm-5.3-flash', ok: false });
    await send('hi');
    await settle();
    expect(lastModelUsed()).toBe('ministral-3b-latest');
  });

  it('refuses a pool it cannot honour', async () => {
    const empty = await call('PUT', '/api/router', { mode: 'auto', pool: ['openrouter:not/a-real-model'] });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error).toMatch(/at least one model/i);

    // A hand-typed model has no reported price, so it can't be in the pool.
    await call('POST', '/api/models/custom', { route: 'openrouter', id: 'some/typed-model' });
    const typed = await call('PUT', '/api/router', { mode: 'auto', pool: ['openrouter:some/typed-model', FLASH] });
    expect(typed.json().pool).toEqual([FLASH]);
  });

  it('can be switched off again without losing the pool', async () => {
    await call('PUT', '/api/router', { mode: 'auto', pool: [FLASH] });
    await call('PUT', '/api/router', { mode: 'manual', pool: [FLASH] });
    await send('hi');
    await settle();
    expect(lastModelUsed()).toBe('mistral-small-latest');
    expect((await call('GET', '/api/models')).json().router).toEqual({ mode: 'manual', pool: [FLASH] });
  });
});
