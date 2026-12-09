import { budget, guardSpend } from './budget.ts';
import { DEFAULT_BUDGET, pickContext, trimHistory } from './context.ts';
import type { Config } from './config.ts';
import type { Hub } from './hub.ts';
import type { Images } from './images.ts';
import type { Models } from './models.ts';
import { systemPrompt } from './prompt.ts';
import { chooseModel, DEFAULT_ROUTER, estimateTokens, FAILURE_LIMIT, FAILURE_WINDOW_MS, looksHard, type Picked, type RouterSettings } from './router.ts';
import { ProviderError, streamCompletion, type ChatMessage, type ContentPart } from './provider.ts';
import type { Store } from './store.ts';
import { dateOf, instantOf, wallIn } from './time.ts';
import type { Proposals } from './proposals.ts';
import { runTool, toolDefinitions } from './tools.ts';
import type { Action, Message, Model } from './types.ts';

const HISTORY = 40;
const PHOTO_MESSAGES = 3;
const MAX_TOOL_ROUNDS = 8;

export class ChatEngine {
  private running: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private readonly config: Config;
  private readonly store: Store;
  private readonly models: Models;
  private readonly images: Images;
  private readonly hub: Hub;

  constructor(config: Config, store: Store, models: Models, images: Images, hub: Hub) {
    this.config = config;
    this.store = store;
    this.models = models;
    this.images = images;
    this.hub = hub;
  }

  /** Set by the app, so a call Lyra sets up while chatting is picked up at once. */
  /** Set by the app once it exists. */
  proposals: Proposals | null = null;
  onCallsChanged: () => void = () => {};
  /** And so the phone learns about new reminder times. */
  onTasksChanged: () => void = () => {};

  get busy(): boolean {
    return this.running !== null;
  }

  /** Reply to anything unanswered. Safe to call at any time. */
  kick(): void {
    if (this.running) return;
    this.running = this.drain()
      .catch((error: unknown) => console.error('chat loop failed:', error))
      .finally(() => {
        this.running = null;
        this.hub.broadcast({ type: 'busy', busy: false });
        if (this.hasUnanswered()) this.kick();
      });
    this.hub.broadcast({ type: 'busy', busy: true });
  }

  idle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  stop(): void {
    this.abort?.abort();
  }

  /** "answeredSeq" is the newest user message that has had (or been refused) a reply. */
  /** How many Vault documents are in view in the space they are in. */
  private vaultCount(): number {
    return this.store.library.list().filter((d) => this.store.inScope(d.spaceId)).length;
  }

  /** Their classes and how many flashcards are due, or null when they have no classes. */
  private schoolInfo(): { classes: string[]; due: number } | null {
    const classes = this.store.school.classes();
    if (classes.length === 0) return null;
    const zone = this.store.timeZone();
    return { classes: classes.map((c) => c.name).slice(0, 12), due: this.store.school.dueCount(dateOf(wallIn(Date.now(), zone))) };
  }

  /** Today and tomorrow from their calendar feeds, short enough to always send. */
  private calendarInfo(): { lines: string[] } | null {
    if (this.store.calendar.sources().length === 0) return null;
    const zone = this.store.timeZone();
    const start = instantOf({ ...wallIn(Date.now(), zone), hour: 0, minute: 0 }, zone);
    const events = this.store.calendar.between(start, start + 2 * 86_400_000 - 1, 15);
    const clock = (at: number) => {
      const w = wallIn(at, zone);
      return `${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')}`;
    };
    return {
      lines: events.map((e) => {
        const day = dateOf(wallIn(Math.max(e.start, start), zone));
        const when = e.allDay ? `${day}, all day` : `${day} ${clock(e.start)}${e.end ? `-${clock(e.end)}` : ''}`;
        return `- ${when}: ${e.title}${e.location ? ` (${e.location})` : ''}`;
      }),
    };
  }

  private hasUnanswered(): boolean {
    return this.store.latestUserSeq() > this.store.getSetting('answeredSeq', 0);
  }

  private async drain(): Promise<void> {
    // Texts sent while Lyra is typing get answered together in the next reply.
    while (this.hasUnanswered()) await this.reply();
  }

  /** The owner's chosen model, or (only if they turned Auto on) a cheaper capable one from their pool. */
  private async choose(): Promise<Picked | null> {
    const selected = await this.models.selected();
    const settings = this.store.getSetting<RouterSettings>('router', DEFAULT_ROUTER);
    if (settings.mode !== 'auto') return selected ? { model: selected, note: null } : null;

    const answered = this.store.getSetting('answeredSeq', 0);
    const recent = this.store.recentMessages(HISTORY);
    const pending = recent.filter((m) => m.role === 'user' && m.seq > answered);
    const chars = Math.min(DEFAULT_BUDGET.historyChars, recent.reduce((sum, m) => sum + m.text.length, 0));
    const photos = pending.reduce((sum, m) => sum + m.images.length, 0);
    const since = Date.now() - FAILURE_WINDOW_MS;
    return chooseModel({
      models: await this.models.all(),
      selected,
      settings,
      need: {
        vision: photos > 0,
        tools: true,
        tokens: estimateTokens(chars, photos),
        hard: photos > 0 || looksHard(pending.map((m) => m.text).join('\n')),
      },
      level: budget(this.store).level,
      failing: (m) => this.store.recentFailures(m.id, since).failures >= FAILURE_LIMIT,
    });
  }

  private async reply(): Promise<void> {
    const choice = await this.choose();
    const model = choice?.model ?? null;
    // Read this with no await before the insert below, so a new text can never
    // slip in between "what we're answering" and the reply that answers it.
    const upToSeq = this.store.latestUserSeq();
    const message = this.store.addMessage({ role: 'assistant', model: model?.name ?? null, routeNote: choice?.note ?? null, status: 'streaming' });
    this.hub.broadcast({ type: 'message', message });

    const abort = new AbortController();
    this.abort = abort;
    let text = '';
    const actions: Action[] = [];
    let lastPush = 0;
    const push = (force = false) => {
      if (!force && Date.now() - lastPush < 60) return;
      lastPush = Date.now();
      this.hub.broadcast({ type: 'message', message: { ...message, text, actions } });
    };
    const finish = (patch: Partial<Message>) => {
      const saved = this.store.updateMessage(message.id, { text, actions, ...patch });
      // A cleared chat deletes the row while we are still working on it.
      if (saved) this.hub.broadcast({ type: 'message', message: saved });
    };

    try {
      if (!model) throw new ProviderError('Add your Mistral or OpenRouter key under You, then Setup, to wake me up.');
      guardSpend(this.store, 'chatting');
      const apiKey = this.store.getKey(model.route);
      if (!apiKey) throw new ProviderError('That model\'s API key is missing. Check You, then Setup.');

      const messages = await this.context(model, upToSeq);
      const baseUrl = model.route === 'mistral' ? this.config.mistralBaseUrl : this.config.openrouterBaseUrl;

      for (let round = 0; ; round++) {
        let needsBreak = text.length > 0;
        const started = Date.now();
        let completion: Awaited<ReturnType<typeof streamCompletion>>;
        try {
          completion = await streamCompletion({
            route: model.route, baseUrl, apiKey, model: model.id, messages,
            tools: model.tools && round < MAX_TOOL_ROUNDS
              ? toolDefinitions({ autoMemory: this.store.getSetting('autoMemory', 'on'), vault: this.vaultCount() > 0, school: this.store.school.classes().length > 0 })
              : undefined,
            signal: abort.signal,
            onText: (delta) => {
              if (needsBreak) text += '\n\n';
              needsBreak = false;
              text += delta;
              push();
            },
          });
        } catch (error) {
          // A request the user stopped is not a failure of the model.
          if (!abort.signal.aborted) {
            this.store.recordUsage({ kind: 'chat', route: model.route, model: model.id, ok: false, ms: Date.now() - started, source: 'chat' });
          }
          throw error;
        }
        this.record(model, completion.usage, Date.now() - started);
        if (completion.toolCalls.length === 0 || round >= MAX_TOOL_ROUNDS) break;

        messages.push({
          role: 'assistant',
          content: completion.text,
          tool_calls: completion.toolCalls,
          ...(completion.reasoningDetails.length ? { reasoning_details: completion.reasoningDetails } : {}),
        });
        for (const call of completion.toolCalls) {
          abort.signal.throwIfAborted();
          const { result, action } = runTool(this.store, call.function.name, call.function.arguments, { messageId: message.id, proposals: this.proposals ?? undefined });
          if (action) {
            actions.push(action);
            if (action.type.startsWith('task_')) {
              this.hub.broadcast({ type: 'tasks', tasks: this.store.listTasks() });
              this.onTasksChanged();
            } else if (action.type === 'remembered' || action.type === 'memory_pending' || action.type === 'forgot') {
              this.hub.broadcast({ type: 'memories', memories: this.store.listMemories(), pending: this.store.memories.pendingList() });
            } else if (action.type === 'daily_set') {
              this.hub.broadcast({ type: 'routines', routines: this.store.routines() });
            }
            push(true);
          }
          if (call.function.name.endsWith('_call') || call.function.name === 'lock_in') this.onCallsChanged();
          if (call.function.name === 'grade_card') this.hub.broadcast({ type: 'school' });
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            ...(model.route === 'mistral' ? { name: call.function.name } : {}),
            content: JSON.stringify(result),
          });
        }
      }

      if (!text && actions.length === 0) throw new ProviderError('The model sent back an empty reply. Retry or try another model.');
      finish({ status: 'ok' });
    } catch (error) {
      if (abort.signal.aborted) {
        finish({ status: 'stopped' });
      } else {
        if (!(error instanceof ProviderError)) console.error('reply failed:', error);
        finish({ status: 'error', error: error instanceof ProviderError ? error.message : 'Something broke on the server. Check its logs.' });
      }
    } finally {
      this.abort = null;
      this.store.setSetting('answeredSeq', upToSeq);
      this.hub.broadcast({ type: 'spend', ...budget(this.store) });
    }
  }

  private record(model: Model, usage: { input: number; output: number; cost: number | null } | null, ms: number): void {
    // The provider's own figure when it gives one. Otherwise the catalog price, and
    // nothing at all (never a guess) when the catalog has no price for this model.
    const guess =
      !usage || model.input === null || model.output === null
        ? 0
        : (usage.input * model.input + usage.output * model.output) / 1_000_000;
    this.store.recordUsage({
      kind: 'chat', route: model.route, model: model.id, ms, source: 'chat',
      inputTokens: usage?.input ?? 0, outputTokens: usage?.output ?? 0,
      usd: usage ? (usage.cost ?? guess) : 0,
      estimated: !usage || usage.cost === null,
    });
  }

  private async context(model: Model, upToSeq: number): Promise<ChatMessage[]> {
    const history = trimHistory(
      this.store
        .recentMessages(HISTORY)
        // Include replies sent after the user's text only if they are finished ones.
        .filter((m) => (m.role === 'user' ? m.seq <= upToSeq : (m.status === 'ok' || m.status === 'stopped') && (m.text || m.actions.length))),
      DEFAULT_BUDGET.historyChars,
    );

    const withPhotos = history.filter((m) => m.role === 'user' && m.images.length > 0).slice(-PHOTO_MESSAGES);
    const answered = this.store.getSetting('answeredSeq', 0);
    const pending = history.filter((m) => m.role === 'user' && m.seq > answered);
    if (!model.vision && pending.some((m) => m.images.length > 0)) {
      throw new ProviderError(`${model.name} can't see photos. Pick a model with the photo icon, then retry.`);
    }

    // Was the newest text spoken on a call? Then the reply gets read aloud.
    const onCall = this.store.getSetting('voiceSeq', 0) === upToSeq;
    const lastCall = this.store.getSetting<{ reason: string; answeredAt: number } | null>('lastCall', null);
    const calledAbout = lastCall && Date.now() - lastCall.answeredAt < 30 * 60_000 ? lastCall.reason : null;

    // Only what matters to what they just said goes in front of the model.
    const said = history.filter((m) => m.role === 'user').slice(-2).map((m) => m.text).join(' ');
    const picked = pickContext(this.store, said);

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: systemPrompt({
          now: new Date(),
          timeZone: this.store.getSetting('timeZone', 'UTC'),
          tasks: picked.tasks,
          canUseTools: model.tools,
          calls: this.store.callsWith('scheduled'),
          memories: picked.memories,
          hidden: { tasks: picked.tasksHidden, memories: picked.memoriesHidden },
          routines: this.store.routines(),
          space: this.store.currentSpace(),
          vault: this.vaultCount() > 0 ? { count: this.vaultCount() } : null,
          school: this.schoolInfo(),
          calendar: this.calendarInfo(),
          voice: onCall ? { calledAbout } : undefined,
        }),
      },
    ];

    // A trimmed history should still open with something the user said.
    const start = history.findIndex((m) => m.role === 'user');
    for (const m of history.slice(Math.max(start, 0))) {
      if (m.role === 'assistant') {
        // Plain sentences only: bracketed "tool log" text gets copied by models instead of using the tool.
        const content = m.text || `Done: ${m.actions.map((a) => a.title).join(', ')}`;
        // Notes about calls can land next to a reply. Providers want turns to alternate.
        const last = messages.at(-1);
        if (last?.role === 'assistant') last.content = `${last.content}\n\n${content}`;
        else messages.push({ role: 'assistant', content });
        continue;
      }
      if (m.images.length === 0) {
        messages.push({ role: 'user', content: m.text });
        continue;
      }
      const urls = model.vision && withPhotos.includes(m)
        ? (await Promise.all(m.images.map((id) => this.images.dataUrl(id)))).filter((u): u is string => u !== null)
        : [];
      if (urls.length === 0) {
        messages.push({ role: 'user', content: `${m.text}\n[sent ${m.images.length} photo(s) earlier]`.trim() });
        continue;
      }
      const parts: ContentPart[] = [{ type: 'text', text: m.text || 'Take a look at this.' }];
      for (const url of urls) parts.push({ type: 'image_url', image_url: { url } });
      messages.push({ role: 'user', content: parts });
    }
    // A "missed call" note can arrive after the text being answered. It must not be last.
    while (messages.at(-1)?.role === 'assistant') messages.pop();
    return messages;
  }
}
