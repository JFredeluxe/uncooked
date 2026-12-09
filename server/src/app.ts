import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CallCenter } from './calls.ts';
import { ChatEngine } from './chat.ts';
import { budget, DEFAULT_DAILY_REQUESTS } from './budget.ts';
import { DEFAULT_ROUTER, MAX_POOL, type RouterSettings } from './router.ts';
import { AutomationEngine } from './automation-engine.ts';
import {
  AUTOMATION_TEMPLATES, AutomationError, AutomationInput, AutomationPatch, DEFAULT_QUIET, QuietSchema, type Quiet,
} from './automations.ts';
import { DEFAULT_COOKED, type CookedSettings } from './cooked.ts';
import { CATEGORIES, DEFAULT_LIMIT_MB, LibraryError, MIN_LIMIT_MB } from './library.ts';
import { loadPdfReader } from './library-pdf.ts';
import type { PdfReader } from './library-extract.ts';
import { MEMORY_KINDS } from './memory.ts';
import { MAX_INSTRUCTIONS, MAX_NAME, SPACE_TEMPLATES, SpaceError } from './spaces.ts';
import { ClassInput, ClassPatch, ItemInput, ItemPatch, SchoolError } from './school.ts';
import { ApplyScan, MAX_CARDS_AT_ONCE, SchoolService } from './school-service.ts';
import { GRADES } from './srs.ts';
import { durationOf, summarizeCall, transcriptOf } from './call-history.ts';
import { makeCompleter } from './study-gen.ts';
import { CalendarError, SourceInput } from './calendar.ts';
import { CalendarSync, type FeedFetcher } from './calendar-sync.ts';
import { connectors } from './connectors.ts';
import { CALLBACK_PATH, GoogleCalendar, GoogleError } from './google.ts';
import { fetchFeed } from './safe-fetch.ts';
import { instantOf, wallIn } from './time.ts';
import { PlanError, Proposals } from './proposals.ts';
import { Backup, Cloud } from './cloud.ts';
import type { Config } from './config.ts';
import { BackupBox, Vault } from './crypto.ts';
import { Hub } from './hub.ts';
import { Images, MAX_IMAGE_BYTES, MAX_IMAGES_PER_MESSAGE, sniffImage } from './images.ts';
import { Models } from './models.ts';
import { ProviderError } from './provider.ts';
import { Push, type Send } from './push.ts';
import { Reminders } from './reminders.ts';
import { Store } from './store.ts';
import { REPEATS, ROUTES, type Device, type Repeat, type Route } from './types.ts';
import { VERSION } from './version.ts';
import { MAX_AUDIO_BYTES, MAX_SPOKEN_CHARS, Voice, wavSeconds } from './voice.ts';

const COOKIE = 'lyra_session';
const COOKIE_AGE = 400 * 24 * 60 * 60; // the longest browsers allow
const INVITE_MS = 10 * 60 * 1000;
// The Google callback has no session: the browser comes back from google.com, and the login cookie is not sent
// on that cross-site trip. It is protected by a one-time random value instead (see google.ts).
const PUBLIC = new Set(['/api/health', '/api/session', '/api/pair', CALLBACK_PATH]);

class HttpError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    device?: Device;
  }
}

const route = z.enum(ROUTES as [Route, ...Route[]]);
const due = z.string().max(40).refine((v) => !Number.isNaN(Date.parse(v)), 'not a valid date').nullable();

const repeat = z.enum(REPEATS as [Repeat, ...Repeat[]]);
const timeZone = z.string().max(60).optional();

const Bodies = {
  vaultPatch: z.object({
    name: z.string().trim().min(1).max(120).optional(),
    category: z.string().trim().max(30).optional(),
    tags: z.array(z.string().max(40)).max(20).optional(),
    spaceId: z.string().max(64).nullable().optional(),
  }),
  vaultLimit: z.object({ mb: z.number().int().min(MIN_LIMIT_MB).max(100_000) }),
  vaultSearch: z.object({
    q: z.string().max(200).default(''),
    category: z.string().max(30).optional(),
    tag: z.string().max(24).optional(),
    kind: z.enum(['pdf', 'docx', 'txt', 'md', 'image']).optional(),
  }),
  calendarSource: SourceInput,
  calendarName: z.object({ name: z.string().trim().min(1, 'Give it a name.').max(60) }),
  vaultUpload: z.object({
    name: z.string().trim().min(1).max(200),
    category: z.string().max(30).optional(),
    tags: z.string().max(300).optional(),
    space: z.string().max(64).optional(),
  }),
  schoolClass: ClassInput,
  schoolClassPatch: ClassPatch,
  schoolItem: ItemInput.omit({ classId: true }).extend({ classId: z.string().min(1).max(64) }),
  schoolItemPatch: ItemPatch,
  schoolDocs: z.object({ docIds: z.array(z.string().max(64)).max(100) }),
  schoolScan: z.object({ docId: z.string().min(1).max(64) }),
  schoolApply: ApplyScan,
  schoolNeed: z.object({
    target: z.coerce.number().min(0).max(100),
    category: z.string().trim().min(1).max(40),
    possible: z.coerce.number().positive().max(100_000),
  }),
  schoolCard: z.object({ front: z.string().trim().min(1).max(300), back: z.string().trim().min(1).max(600) }),
  schoolCardPatch: z.object({ front: z.string().trim().min(1).max(300).optional(), back: z.string().trim().min(1).max(600).optional() }),
  schoolMake: z.object({
    docIds: z.array(z.string().max(64)).max(20).optional(),
    topic: z.string().trim().max(120).optional(),
    count: z.number().int().min(1).max(MAX_CARDS_AT_ONCE).optional(),
  }),
  schoolReview: z.object({ grade: z.enum(GRADES as unknown as [string, ...string[]]), sessionId: z.string().max(64).nullish() }),
  schoolSession: z.object({ kind: z.enum(['review', 'quiz', 'tutor']).default('review') }),
  schoolQuiz: z.object({ count: z.coerce.number().int().min(1).max(30).default(8) }),
  schoolPlan: z.object({ classId: z.string().max(64).optional(), minutes: z.coerce.number().int().min(10).max(120).optional() }),
  schoolPlanApply: z.object({ itemId: z.string().min(1).max(64), minutes: z.number().int().min(10).max(120).optional() }),
  automation: AutomationInput,
  automationPatch: AutomationPatch,
  quiet: QuietSchema,
  pair: z.object({ code: z.string().min(4).max(20), name: z.string().trim().min(1).max(60) }),
  message: z.object({
    text: z.string().max(8000),
    images: z.array(z.uuid()).max(MAX_IMAGES_PER_MESSAGE).default([]),
    clientId: z.uuid(),
    timeZone: z.string().max(60).optional(),
    /** Said on a call, so the reply is written to be spoken. */
    voice: z.boolean().optional(),
  }),
  speak: z.object({ text: z.string().trim().min(1).max(MAX_SPOKEN_CHARS) }),
  call: z.object({ reason: z.string().trim().max(200).default(''), inSeconds: z.number().int().min(0).max(3600).default(0) }),
  push: z.object({
    endpoint: z.url({ protocol: /^https$/ }).max(1000),
    keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
  }),
  model: z.object({ key: z.string().min(3).max(200) }),
  router: z.object({
    mode: z.enum(['manual', 'auto']),
    /** Models Auto may use. Only these, never anything else. */
    pool: z.array(z.string().min(3).max(200)).max(MAX_POOL),
  }),
  customModel: z.object({ route, id: z.string().trim().regex(/^[\w./:~-]{2,120}$/, 'That does not look like a model ID.') }),
  key: z.object({ key: z.string().trim().min(8).max(400).regex(/^\S+$/, 'Keys have no spaces.') }),
  settings: z.object({
    spendCap: z.number().min(0).max(100_000).nullable().optional(),
    /** A second safety net: most requests Uncooked may make to a model or voice service in a day. */
    dailyRequestLimit: z.number().int().min(20).max(100_000).optional(),
    /** Whether Lyra may save notes about you by herself: on, only after you say yes, or off. */
    autoMemory: z.enum(['on', 'ask', 'off']).optional(),
  }),
  cooked: z.object({
    enabled: z.boolean(),
    tone: z.enum(['playful', 'plain']),
    sensitivity: z.enum(['chill', 'normal', 'strict']),
    lookahead: z.enum(['today', 'tomorrow', 'week']),
  }),
  confirm: z.object({ confirm: z.boolean().default(false) }),
  usageQuery: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }),
  task: z.object({
    title: z.string().trim().min(1).max(200), note: z.string().max(1000).optional(), due: due.optional(),
    repeat: repeat.optional(), timeZone,
    /** Lets a retried request (a flaky connection, a second tap) be recognised and not saved twice. */
    clientId: z.string().trim().min(8).max(64).optional(),
    /** Which space it goes in. Left out means the space you are in; null means no space. */
    spaceId: z.string().max(64).nullable().optional(),
  }),
  taskPatch: z.object({
    title: z.string().trim().min(1).max(200).optional(),
    note: z.string().max(1000).optional(),
    due: due.optional(),
    done: z.boolean().optional(),
    repeat: repeat.optional(),
    timeZone,
    spaceId: z.string().max(64).nullable().optional(),
  }),
  space: z.object({
    name: z.string().trim().min(1).max(MAX_NAME).optional(),
    instructions: z.string().max(MAX_INSTRUCTIONS).optional(),
    template: z.string().max(30).optional(),
    shared: z.boolean().optional(),
  }),
  spaceOrder: z.object({ ids: z.array(z.string().max(64)).max(50) }),
  spaceActive: z.object({ id: z.string().max(64).nullable() }),
  spaceRemove: z.object({ items: z.enum(['move', 'delete']).default('move') }),
  memory: z.object({
    text: z.string().trim().min(3).max(200),
    kind: z.enum(MEMORY_KINDS).optional(),
    category: z.string().trim().max(30).optional(),
    pinned: z.boolean().optional(),
    expiresInDays: z.number().int().min(1).max(365).optional(),
  }),
  memoryPatch: z.object({
    text: z.string().trim().min(3).max(200).optional(),
    kind: z.enum(MEMORY_KINDS).optional(),
    category: z.string().trim().max(30).optional(),
    pinned: z.boolean().optional(),
    expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
  }),
  memoryQuery: z.object({
    q: z.string().trim().max(100).optional(),
    kind: z.enum(MEMORY_KINDS).optional(),
    category: z.string().trim().max(30).optional(),
  }),
  focus: z.object({ minutes: z.number().int().min(1).max(180), label: z.string().trim().max(80).default(''), timeZone }),
  routines: z.object({
    reminders: z.object({
      on: z.boolean(),
      lead: z.union([z.literal(0), z.literal(10), z.literal(30), z.literal(60), z.literal(1440)]),
    }).optional(),
    dailyCall: z.object({ on: z.boolean(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Pick a time.') }).optional(),
    timeZone,
  }),
};

function query<T extends z.ZodType>(schema: T, request: FastifyRequest): z.infer<T> {
  const parsed = schema.safeParse(request.query);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Bad request');
  return parsed.data;
}

function body<T extends z.ZodType>(schema: T, request: FastifyRequest): z.infer<T> {
  const parsed = schema.safeParse(request.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Bad request');
  return parsed.data;
}

const validTimeZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/** Browsers always send Origin on cross-site writes and socket upgrades. */
function sameOrigin(request: FastifyRequest): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === request.host;
  } catch {
    return false;
  }
}

function tokenFrom(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7);
  return request.cookies[COOKIE] ?? null;
}

function setSession(request: FastifyRequest, reply: FastifyReply, token: string): void {
  reply.setCookie(COOKIE, token, {
    path: '/', httpOnly: true, sameSite: 'strict', secure: request.protocol === 'https', maxAge: COOKIE_AGE,
  });
}

export async function buildApp(
  config: Config,
  overrides: { sendPush?: Send; ringMs?: number; pdfReader?: PdfReader | null; fetchFeed?: FeedFetcher } = {},
) {
  mkdirSync(config.dataDir, { recursive: true });
  if (config.supabase && !config.secretKey) {
    // A key kept on disk would vanish with the disk, taking the saved API keys with it.
    throw new Error('Add SECRET_KEY: any long random text you make up. It locks your saved API keys and your backups.');
  }
  const cloud =
    config.supabase && config.secretKey
      ? new Cloud(config.supabase.url, config.supabase.key, new BackupBox(config.secretKey, config.previousSecretKey))
      : null;
  await cloud?.restore(config.dataDir);
  const store = new Store(config.dataDir, new Vault(config.dataDir, config.secretKey, config.previousSecretKey));
  store.recoverInterrupted();
  store.library.useCloud(cloud);
  // null means "pretend there is no PDF reader" (tests); undefined means "use the real one if it is installed".
  store.library.usePdfReader(overrides.pdfReader === null ? undefined : (overrides.pdfReader ?? (await loadPdfReader())));
  const hub = new Hub();
  const models = new Models(config, store);
  const images = new Images(config.dataDir, store, cloud);
  const backup = cloud ? new Backup(cloud, store.db, config.dataDir) : null;
  // Saving once now means a key that can read but not write fails at startup.
  await backup?.flush();
  backup?.start(config.backupMs);
  const engine = new ChatEngine(config, store, models, images, hub);
  const voice = new Voice(config, store);
  const calls = new CallCenter(store, hub, overrides.ringMs);
  const push = new Push(config, store, overrides.sendPush);
  push.follow(calls);
  const reminders = new Reminders(store, hub, push, () => calls.touch());
  const automations = new AutomationEngine({ store, hub, push, changed: () => calls.touch() });
  const google = new GoogleCalendar({ config, calendar: store.calendar, timeZone: () => store.timeZone() });
  const calendar = new CalendarSync(store, overrides.fetchFeed ?? ((url) => fetchFeed(url)), () => hub.broadcast({ type: 'calendar' }), google);
  engine.onCallsChanged = () => {
    calls.tick();
    hub.broadcast({ type: 'calls', upcoming: calls.upcoming() });
    calls.touch();
  };
  engine.onTasksChanged = () => calls.touch();
  // Plans Lyra makes. What they change is announced like any other change to the list.
  const proposals = new Proposals(
    store,
    (proposal) => hub.broadcast({ type: 'proposal', proposal }),
    () => {
      hub.broadcast({ type: 'tasks', tasks: store.listTasks() });
      calls.touch();
    },
  );
  proposals.recover();
  engine.proposals = proposals;

  /** Every request that cares says which zone the user is in right now. */
  const useTimeZone = (zone: string | undefined) => {
    if (!zone || zone === store.timeZone() || !validTimeZone(zone)) return;
    store.setSetting('timeZone', zone);
    calls.replanDaily();
  };

  // Only a proxy on this machine or its private network may say who the caller
  // is. Trusting every hop would let a stranger fake an address and dodge the
  // pairing rate limit once the app has a public URL.
  const app = Fastify({
    trustProxy: config.trustProxy ? 'loopback, uniquelocal' : false,
    bodyLimit: 256 * 1024,
    forceCloseConnections: true,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        // blob: for the worker that draws the liquid glass lenses.
        workerSrc: ["'self'", 'blob:'],
        manifestSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
  });
  await app.register(cookie);
  // Every signed-in device gets the same generous allowance, and the costly routes
  // below get a tighter one. Runs after sign-in, so it counts by device and not by address.
  await app.register(rateLimit, {
    global: true,
    hook: 'preHandler',
    max: 300,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.device?.id ?? request.ip,
    allowList: (request) => !request.url.startsWith('/api/'),
    errorResponseBuilder: (_request, context) =>
      Object.assign(new Error(`Easy there, that's a lot of requests. Try again in ${context.after}.`), { statusCode: 429 }),
  });
  await app.register(websocket, { options: { maxPayload: 4096 } });

  app.addContentTypeParser(
    ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
    { parseAs: 'buffer', bodyLimit: MAX_IMAGE_BYTES },
    (_request, payload, done) => done(null, payload),
  );

  // Documents for the Vault arrive as plain bytes, with the name in the address.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: config.vaultFileBytes }, (_request, payload, done) =>
    done(null, payload),
  );

  app.addContentTypeParser('audio/wav', { parseAs: 'buffer', bodyLimit: MAX_AUDIO_BYTES }, (_request, payload, done) =>
    done(null, payload),
  );

  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    // Problems at Mistral or OpenRouter have messages written for the user.
    if (error instanceof ProviderError) return reply.status(502).send({ error: error.message });
    const status = error.statusCode ?? 500;
    if (status >= 500) console.error(error);
    reply.status(status).send({ error: status >= 500 ? 'Something broke on the server.' : error.message });
  });

  app.addHook('onRequest', async (request) => {
    const url = request.url.split('?')[0]!;
    if (!url.startsWith('/api/')) return;
    const writes = !['GET', 'HEAD', 'OPTIONS'].includes(request.method) || url === '/api/ws';
    if (writes && !sameOrigin(request)) throw new HttpError(403, 'Cross-site request blocked.');
    if (PUBLIC.has(url)) return;
    const token = tokenFrom(request);
    const device = token ? store.deviceForToken(token) : null;
    if (!device) throw new HttpError(401, 'This device is not paired.');
    request.device = device;
  });

  app.addHook('onSend', async (request, reply) => {
    if (request.url.startsWith('/api/') && !reply.getHeader('cache-control')) reply.header('cache-control', 'no-store');
  });

  const announceModels = () => hub.broadcast({ type: 'models' });
  const announceTasks = () => {
    hub.broadcast({ type: 'tasks', tasks: store.listTasks() });
    calls.touch(); // new dates mean new reminder times
  };
  const announceMemories = () =>
    hub.broadcast({ type: 'memories', memories: store.listMemories(), pending: store.memories.pendingList() });
  const spend = () => budget(store);

  const logo = (name: Route): string | null => {
    for (const ext of ['svg', 'png']) {
      if (existsSync(path.join(config.webDir, 'logos', `${name}.${ext}`))) return `/logos/${name}.${ext}`;
    }
    return null;
  };

  // --- pairing ---

  app.get('/api/health', async () => ({ ok: true, version: VERSION }));

  app.get('/api/session', async (request, reply) => {
    const token = tokenFrom(request);
    const device = token ? store.deviceForToken(token) : null;
    // Visiting the app keeps the session cookie from expiring.
    if (device && request.cookies[COOKIE]) setSession(request, reply, request.cookies[COOKIE]);
    return { device };
  });

  app.post('/api/pair', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { code, name } = body(Bodies.pair, request);
    const wait = store.pairLockedFor();
    if (wait > 0) {
      throw new HttpError(429, `Too many wrong codes. Pairing is paused for ${Math.ceil(wait / 60_000)} min. Your codes are still good after that.`);
    }
    const result = store.pair(code, name);
    if (!result) {
      store.noteFailedPair();
      throw new HttpError(403, 'That code is wrong or expired.');
    }
    setSession(request, reply, result.token);
    hub.broadcast({ type: 'devices' });
    return reply.status(201).send({ device: result.device });
  });

  app.get('/api/devices', async (request) => ({
    devices: store.listDevices().map((d) => ({ ...d, current: d.id === request.device!.id })),
  }));

  app.post('/api/devices/invite', async (request) => {
    const { code, expiresAt } = store.createPairCode(INVITE_MS);
    const base = config.publicUrl ?? `${request.protocol}://${request.host}`;
    // The code rides in the #fragment, which is never sent to the server or logged.
    return { code, expiresAt, url: `${base}/#pair=${code}` };
  });

  app.delete<{ Params: { id: string } }>('/api/devices/:id', async (request, reply) => {
    if (!store.removeDevice(request.params.id)) throw new HttpError(404, 'No such device.');
    hub.disconnect(request.params.id);
    hub.broadcast({ type: 'devices' });
    if (request.params.id === request.device!.id) reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  // --- state and sync ---

  app.get('/api/state', async (request) => ({
    device: request.device,
    messages: store.recentMessages(300),
    tasks: store.listTasks(),
    keys: store.keyStatus(),
    spend: spend(),
    busy: engine.busy,
    logos: { mistral: logo('mistral'), openrouter: logo('openrouter') },
    ringing: calls.ringing(),
    upcomingCalls: calls.upcoming(),
    pushKey: push.publicKey,
    memories: store.listMemories(),
    pendingMemories: store.memories.pendingList(),
    proposals: proposals.list(20),
    autoMemory: store.getSetting('autoMemory', 'on'),
    routines: store.routines(),
    cooked: store.getSetting<CookedSettings>('cooked', DEFAULT_COOKED),
    ...spaceState(),
  }));

  app.get('/api/ws', { websocket: true }, (socket, request) => {
    hub.add(socket, request.device!.id);
    const ping = setInterval(() => socket.readyState === socket.OPEN && socket.ping(), 30_000);
    socket.on('close', () => clearInterval(ping));
  });

  // --- chat ---

  app.post('/api/messages', { config: { rateLimit: { max: 40, timeWindow: '1 minute' } } }, async (request, reply) => {
    const input = body(Bodies.message, request);
    const text = input.text.trim();
    if (!text && input.images.length === 0) throw new HttpError(400, 'Nothing to send.');
    // A retried send must not post the same text twice.
    const existing = store.messageByClientId(input.clientId);
    if (existing) return { message: existing };
    if (input.images.some((id) => !store.imageMime(id))) throw new HttpError(400, 'A photo failed to upload. Add it again.');
    useTimeZone(input.timeZone);
    const message = store.addMessage({ role: 'user', text, images: input.images, clientId: input.clientId });
    if (input.voice) store.setSetting('voiceSeq', message.seq);
    hub.broadcast({ type: 'message', message });
    engine.kick();
    return reply.status(201).send({ message });
  });

  app.post<{ Params: { id: string } }>('/api/messages/:id/retry', async (request) => {
    if (engine.busy) throw new HttpError(409, 'Lyra is still replying.');
    const history = store.recentMessages(100);
    const failed = history.findLast((m) => m.role === 'assistant');
    if (!failed || failed.id !== request.params.id || (failed.status !== 'error' && failed.status !== 'stopped')) {
      throw new HttpError(400, 'Only the latest reply can be retried.');
    }
    const asked = history.findLast((m) => m.role === 'user' && m.seq < failed.seq);
    if (!asked) throw new HttpError(400, 'Nothing to retry.');
    store.deleteMessage(failed.id);
    hub.broadcast({ type: 'message_removed', id: failed.id });
    store.setSetting('answeredSeq', asked.seq - 1);
    engine.kick();
    return { ok: true };
  });

  app.post('/api/stop', async () => {
    engine.stop();
    return { ok: true };
  });

  app.delete('/api/messages', async () => {
    engine.stop();
    await engine.idle();
    await images.remove(store.clearChat());
    hub.broadcast({ type: 'cleared' });
    return { ok: true };
  });

  app.post('/api/images', { bodyLimit: MAX_IMAGE_BYTES, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const data = request.body;
    if (!Buffer.isBuffer(data)) throw new HttpError(415, 'Send a JPEG, PNG, WebP or GIF.');
    const mime = sniffImage(data);
    if (!mime) throw new HttpError(415, 'That file is not a photo I can read.');
    return reply.status(201).send({ id: await images.save(data, mime) });
  });

  app.get<{ Params: { id: string } }>('/api/images/:id', async (request, reply) => {
    const image = await images.read(request.params.id);
    if (!image) throw new HttpError(404, 'Photo not found.');
    return reply.header('cache-control', 'private, max-age=31536000, immutable').type(image.mime).send(image.data);
  });

  // --- calls ---

  app.post('/api/voice/hear', { bodyLimit: MAX_AUDIO_BYTES, config: { rateLimit: { max: 90, timeWindow: '1 minute' } } }, async (request) => {
    const data = request.body;
    const seconds = Buffer.isBuffer(data) ? wavSeconds(data) : null;
    if (!Buffer.isBuffer(data) || seconds === null) throw new HttpError(415, 'Send a WAV recording.');
    const text = await voice.hear(data, seconds);
    hub.broadcast({ type: 'spend', ...spend() });
    return { text };
  });

  app.post('/api/voice/say', { config: { rateLimit: { max: 90, timeWindow: '1 minute' } } }, async (request, reply) => {
    const audio = await voice.say(body(Bodies.speak, request).text);
    hub.broadcast({ type: 'spend', ...spend() });
    return reply.type('audio/mpeg').send(audio);
  });

  // The Android app holds this request open, so it hears about a call or reminder the moment it happens.
  app.get<{ Querystring: { wait?: string; seen?: string } }>('/api/calls', async (request, reply) => {
    const current = () => {
      const ringing = calls.ringing();
      const upcoming = calls.upcoming().slice(0, 20);
      const nudges = store.nudgesSince(Date.now() - 6 * 3_600_000);
      const reminderTimes = reminders.upcoming();
      const sig = [
        ringing?.id ?? '-',
        ...upcoming.map((c) => `${c.id}@${c.at}`),
        `n:${nudges[0]?.id ?? '-'}`,
        `r:${reminderTimes.join('.')}`,
      ].join(',');
      return { sig, ringing, upcoming, nudges, reminders: reminderTimes };
    };
    const seconds = Math.min(Math.max(Number(request.query.wait) || 0, 0), 55);
    if (seconds > 0 && request.query.seen === current().sig) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          unwatch();
          reply.raw.off('close', done);
          resolve();
        };
        const unwatch = calls.watch(done);
        const timer = setTimeout(done, seconds * 1000);
        reply.raw.once('close', done);
      });
    }
    return current();
  });

  app.post('/api/calls', async (request, reply) => {
    const { reason, inSeconds } = body(Bodies.call, request);
    if (calls.upcoming().length >= 20) throw new HttpError(409, 'There are already 20 calls waiting.');
    const call = calls.schedule(reason, Date.now() + inSeconds * 1000);
    calls.tick();
    return reply.status(201).send({ call });
  });

  app.post<{ Params: { id: string } }>('/api/calls/:id/answer', async (request) => {
    const answered = calls.answer(request.params.id);
    if (!answered) throw new HttpError(409, 'That call is no longer ringing.');
    const { opening, ...call } = answered;
    return { call, opening };
  });

  app.post<{ Params: { id: string } }>('/api/calls/:id/decline', async (request) => {
    if (!calls.decline(request.params.id)) throw new HttpError(409, 'That call is no longer ringing.');
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/calls/:id', async (request) => {
    if (!calls.cancel(request.params.id)) throw new HttpError(404, 'That call is not waiting any more.');
    return { ok: true };
  });

  // --- call history ---

  const OVER = ['answered', 'declined', 'missed'];
  const finishedCall = (id: string) => {
    const call = store.callRecord(id);
    if (!call || !OVER.includes(call.status)) throw new HttpError(404, 'No such call in the history.');
    return call;
  };
  const callView = (call: ReturnType<typeof finishedCall>) => ({ call, seconds: durationOf(call), lines: transcriptOf(store, call).length });

  app.get('/api/calls/history', async () => ({ calls: store.callHistory(60).map(callView) }));

  // Picking up the phone yourself is a call too, so it is kept for the history.
  app.post('/api/calls/live', async (_request, reply) => reply.status(201).send({ call: calls.startOutgoing() }));

  app.delete('/api/calls/history', async () => ({ removed: store.clearCallHistory() }));

  app.get<{ Params: { id: string } }>('/api/calls/:id', async (request) => {
    const call = finishedCall(request.params.id);
    return { ...callView(call), transcript: transcriptOf(store, call) };
  });

  app.post<{ Params: { id: string } }>('/api/calls/:id/end', async (request) => {
    const record = store.callRecord(request.params.id);
    if (!record) throw new HttpError(404, 'No such call.');
    // Hanging up twice, or from two devices, is fine.
    return { call: calls.end(request.params.id) ?? record };
  });

  app.post<{ Params: { id: string } }>(
    '/api/calls/:id/summary',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request) => {
      const call = finishedCall(request.params.id);
      const lines = transcriptOf(store, call);
      if (lines.length === 0) throw new HttpError(409, 'Nothing was said on that call, so there is nothing to summarise.');
      const summary = await summarizeCall(makeCompleter({ store, models, config }, 'call', { kind: 'call', for: 'call summaries' }), lines);
      const saved = store.setCallSummary(call.id, summary);
      hub.broadcast({ type: 'call', call: saved!, upcoming: calls.upcoming() });
      return { call: saved };
    },
  );

  app.delete<{ Params: { id: string } }>('/api/calls/:id/record', async (request) => {
    finishedCall(request.params.id);
    store.deleteCallRecord(request.params.id);
    hub.broadcast({ type: 'calls', upcoming: calls.upcoming() });
    return { ok: true };
  });

  app.post('/api/focus', async (request, reply) => {
    const { minutes, label, timeZone: zone } = body(Bodies.focus, request);
    useTimeZone(zone);
    const call = calls.startFocus(minutes, label);
    return reply.status(201).send({ call });
  });

  app.delete('/api/focus', async () => {
    if (!calls.stopFocus()) throw new HttpError(404, 'No lock-in is running.');
    return { ok: true };
  });

  app.put('/api/routines', async (request) => {
    const input = body(Bodies.routines, request);
    useTimeZone(input.timeZone);
    if (input.reminders) store.setSetting('reminders', input.reminders);
    if (input.dailyCall) calls.setDaily(input.dailyCall);
    hub.broadcast({ type: 'routines', routines: store.routines() });
    calls.touch();
    return store.routines();
  });

  app.put('/api/cooked', async (request) => {
    const input = body(Bodies.cooked, request);
    store.setSetting('cooked', input satisfies CookedSettings);
    hub.broadcast({ type: 'cooked', cooked: input });
    return input;
  });

  // --- spaces ---

  const spaceState = () => ({ spaces: store.spaces.list({ includeArchived: true }), activeSpace: store.activeSpace() });
  const announceSpaces = () => hub.broadcast({ type: 'spaces', ...spaceState() });
  const guard = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (error) {
      if (error instanceof SchoolError || error instanceof CalendarError) throw new HttpError(error.status, error.message);
      if (error instanceof SpaceError || error instanceof AutomationError) throw new HttpError(400, error.message);
      throw error;
    }
  };

  const guardAsync = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof SchoolError || error instanceof CalendarError) throw new HttpError(error.status, error.message);
      throw error;
    }
  };

  app.get('/api/spaces', async () => ({ ...spaceState(), templates: SPACE_TEMPLATES }));

  app.post('/api/spaces', async (request, reply) => {
    const space = guard(() => store.spaces.create(body(Bodies.space, request)));
    announceSpaces();
    return reply.status(201).send({ space });
  });

  // Registered before :id so "order" and "active" are not read as ids.
  app.put('/api/spaces/order', async (request) => {
    store.spaces.reorder(body(Bodies.spaceOrder, request).ids);
    announceSpaces();
    return spaceState();
  });

  app.put('/api/spaces/active', async (request) => {
    const { id } = body(Bodies.spaceActive, request);
    if (id !== null && !store.spaces.get(id)) throw new HttpError(404, 'That space does not exist.');
    if (id !== null && store.spaces.get(id)!.archivedAt !== null) throw new HttpError(400, 'Bring that space back from the archive first.');
    store.setSetting('activeSpace', id);
    announceSpaces();
    return spaceState();
  });

  app.patch<{ Params: { id: string } }>('/api/spaces/:id', async (request) => {
    const space = guard(() => store.spaces.update(request.params.id, body(Bodies.space.omit({ template: true }), request)));
    if (!space) throw new HttpError(404, 'No such space.');
    announceSpaces();
    return { space };
  });

  app.post<{ Params: { id: string } }>('/api/spaces/:id/archive', async (request) => {
    const space = store.spaces.archive(request.params.id, true);
    if (!space) throw new HttpError(404, 'No such space.');
    // Leaving it for All, so coming back from the archive later does not pull you into it.
    if (store.getSetting<string | null>('activeSpace', null) === space.id) store.setSetting('activeSpace', null);
    announceSpaces();
    return { space };
  });

  app.post<{ Params: { id: string } }>('/api/spaces/:id/restore', async (request) => {
    const space = store.spaces.archive(request.params.id, false);
    if (!space) throw new HttpError(404, 'No such space.');
    announceSpaces();
    return { space };
  });

  app.delete<{ Params: { id: string } }>('/api/spaces/:id', async (request) => {
    const { items } = query(Bodies.spaceRemove, request);
    const moved = store.spaces.remove(request.params.id, items);
    if (!moved) throw new HttpError(404, 'No such space.');
    if (store.getSetting<string | null>('activeSpace', null) === request.params.id) store.setSetting('activeSpace', null);
    announceSpaces();
    announceTasks();
    announceMemories();
    return { ok: true, ...moved, items };
  });

  // --- what Lyra knows ---

  app.get('/api/memories', async (request) => {
    const { q, kind, category } = query(Bodies.memoryQuery, request);
    const memories = q ? store.memories.search(q, 50) : store.memories.list();
    return {
      memories: memories.filter((m) => (!kind || m.kind === kind) && (!category || m.category === category)),
      pending: store.memories.pendingList(),
      categories: store.memories.categories(),
      autoMemory: store.getSetting('autoMemory', 'on'),
    };
  });

  app.post('/api/memories', async (request, reply) => {
    const input = body(Bodies.memory, request);
    // Notes about one project stay in the space they were written in. Facts about you apply everywhere.
    const spaceId = input.kind === 'project' ? store.activeSpace() : null;
    const saved = store.memories.add({ ...input, spaceId, source: 'user' }, { onConflict: 'save' });
    if (saved.status === 'full') throw new HttpError(409, 'Memory is full. Remove something first.');
    if (saved.status === 'conflict') throw new HttpError(409, 'That looks like something already saved.');
    announceMemories();
    // A similar note is not an error: say so and let them decide which to keep.
    return reply.status(saved.status === 'saved' ? 201 : 200).send({
      memory: saved.memory,
      similar: saved.status === 'saved' ? saved.similar : [],
    });
  });

  app.patch<{ Params: { id: string } }>('/api/memories/:id', async (request) => {
    const memory = store.memories.update(request.params.id, body(Bodies.memoryPatch, request));
    if (!memory) throw new HttpError(404, 'No such note.');
    announceMemories();
    return { memory, similar: store.memories.similarTo(memory.text, memory.id) };
  });

  app.post<{ Params: { id: string } }>('/api/memories/:id/approve', async (request) => {
    const memory = store.memories.approve(request.params.id);
    if (!memory) throw new HttpError(404, 'Nothing is waiting on that.');
    announceMemories();
    return { memory };
  });

  app.post<{ Params: { id: string } }>('/api/memories/:id/restore', async (request) => {
    if (!store.restoreMemory(request.params.id)) throw new HttpError(404, 'Nothing to bring back.');
    announceMemories();
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/memories/:id', async (request) => {
    if (!store.deleteMemory(request.params.id)) throw new HttpError(404, 'Already gone.');
    announceMemories();
    return { ok: true };
  });

  // --- plans that wait for a yes ---

  const answer = (id: string, act: (id: string) => unknown) => {
    try {
      return { proposal: act(id) };
    } catch (error) {
      if (error instanceof PlanError) throw new HttpError(409, error.message);
      throw error;
    }
  };

  app.get('/api/proposals', async () => ({ proposals: proposals.list(50) }));
  app.post<{ Params: { id: string } }>('/api/proposals/:id/approve', async (request) => answer(request.params.id, (id) => proposals.approve(id)));
  app.post<{ Params: { id: string } }>('/api/proposals/:id/decline', async (request) => answer(request.params.id, (id) => proposals.decline(id)));
  app.post<{ Params: { id: string } }>('/api/proposals/:id/cancel', async (request) => answer(request.params.id, (id) => proposals.cancel(id)));
  app.post<{ Params: { id: string } }>('/api/proposals/:id/undo', async (request) => answer(request.params.id, (id) => proposals.undo(id)));

  // --- backup and usage ---

  app.get('/api/backup', async () => ({
    enabled: backup !== null,
    ...(backup?.info() ?? {}),
    // Photos and the database copy from Uncooked 2.0 were not locked. Say so until they are gone.
    legacy: cloud ? await cloud.hasLegacy().catch(() => null) : false,
  }));

  app.post('/api/backup/verify', { config: { rateLimit: { max: 4, timeWindow: '1 minute' } } }, async () => {
    if (!backup) throw new HttpError(400, 'Backups to Supabase are not set up on this server.');
    return { verified: await backup.verify() };
  });

  app.post('/api/backup/legacy/retire', { config: { rateLimit: { max: 2, timeWindow: '1 minute' } } }, async (request) => {
    if (!cloud || !backup) throw new HttpError(400, 'Backups to Supabase are not set up on this server.');
    if (!body(Bodies.confirm, request).confirm) throw new HttpError(400, 'Confirm to delete the old unlocked copy.');
    await backup.flush();
    const checked = await backup.verify();
    if (!checked?.ok) throw new HttpError(409, `The locked backup did not check out, so the old copy stays. ${checked?.message ?? ''}`);
    return { retired: await cloud.retireLegacy() };
  });

  app.get('/api/usage', async (request) => {
    const { month } = query(Bodies.usageQuery, request);
    return {
      usage: store.usageSummary(month),
      budget: budget(store),
      dailyRequestLimit: store.getSetting('dailyRequestLimit', DEFAULT_DAILY_REQUESTS),
      requestsToday: store.requestsSince(Date.now() - 24 * 3_600_000),
    };
  });

  // Everything except keys and sign-ins.
  app.get('/api/export', async (_request, reply) =>
    reply
      .header('content-disposition', `attachment; filename="uncooked-backup-${new Date().toISOString().slice(0, 10)}.json"`)
      .send({
        exportedAt: new Date().toISOString(),
        tasks: store.listTasks(),
        memories: store.listMemories(),
        messages: store.allMessages(),
      }),
  );

  app.put('/api/push', async (request) => {
    store.setPushTarget(request.device!.id, body(Bodies.push, request));
    return { ok: true };
  });

  // --- models ---

  app.get<{ Querystring: { refresh?: string } }>('/api/models', async (request) => ({
    ...(await models.catalog(request.query.refresh === '1')),
    custom: models.customList(),
    router: store.getSetting<RouterSettings>('router', DEFAULT_ROUTER),
  }));

  // Auto picks only among models whose price the provider reported, with tools, never hand-typed ones.
  app.put('/api/router', async (request) => {
    const input = body(Bodies.router, request);
    const usable = new Set((await models.all()).filter((m) => !m.custom && m.input !== null && m.output !== null && m.tools).map((m) => m.key));
    const pool = [...new Set(input.pool)].filter((key) => usable.has(key));
    if (input.mode === 'auto' && pool.length === 0) {
      throw new HttpError(400, 'Pick at least one model for Auto to use. It needs a known price and tool support.');
    }
    store.setSetting('router', { mode: input.mode, pool } satisfies RouterSettings);
    announceModels();
    return { mode: input.mode, pool };
  });

  app.put('/api/model', async (request) => {
    const { key } = body(Bodies.model, request);
    if (!(await models.all()).some((m) => m.key === key)) throw new HttpError(404, 'That model is not available.');
    store.setSetting('selectedModel', key);
    announceModels();
    return { ok: true };
  });

  app.post('/api/models/custom', async (request) => {
    const input = body(Bodies.customModel, request);
    const list = models.customList().filter((m) => !(m.route === input.route && m.id === input.id));
    store.setSetting('customModels', [...list, input]);
    announceModels();
    return { ok: true };
  });

  app.delete('/api/models/custom', async (request) => {
    const input = body(Bodies.customModel, request);
    store.setSetting('customModels', models.customList().filter((m) => !(m.route === input.route && m.id === input.id)));
    announceModels();
    return { ok: true };
  });

  // --- keys and settings ---

  const routeParam = (value: string): Route => {
    const parsed = route.safeParse(value);
    if (!parsed.success) throw new HttpError(404, 'No such provider.');
    return parsed.data;
  };

  const keysChanged = (provider: Route) => {
    models.invalidate(provider);
    hub.broadcast({ type: 'keys', keys: store.keyStatus() });
    announceModels();
  };

  app.put<{ Params: { provider: string } }>('/api/keys/:provider', async (request) => {
    const provider = routeParam(request.params.provider);
    const { key } = body(Bodies.key, request);
    const check = await models.verifyKey(provider, key);
    if (check === 'rejected') throw new HttpError(400, 'That key was rejected. Check you copied all of it.');
    store.setKey(provider, key);
    keysChanged(provider);
    return { verified: check === 'ok' };
  });

  app.delete<{ Params: { provider: string } }>('/api/keys/:provider', async (request) => {
    const provider = routeParam(request.params.provider);
    store.deleteKey(provider);
    keysChanged(provider);
    return { ok: true };
  });

  app.put('/api/settings', async (request) => {
    const { spendCap, dailyRequestLimit, autoMemory } = body(Bodies.settings, request);
    if (spendCap !== undefined) store.setSetting('spendCap', spendCap);
    if (dailyRequestLimit !== undefined) store.setSetting('dailyRequestLimit', dailyRequestLimit);
    if (autoMemory !== undefined) store.setSetting('autoMemory', autoMemory);
    hub.broadcast({ type: 'spend', ...spend() });
    return spend();
  });

  // --- tasks ---

  app.post('/api/tasks', async (request, reply) => {
    const { timeZone: zone, ...input } = body(Bodies.task, request);
    useTimeZone(zone);
    if (input.spaceId && !store.spaces.get(input.spaceId)) throw new HttpError(404, 'That space does not exist.');
    // Left out means "in the space I'm in".
    const spaceId = input.spaceId === undefined ? store.activeSpace() : input.spaceId;
    const { task, fresh } = store.addTaskOnce({ ...input, spaceId, source: 'user' });
    if (fresh) announceTasks();
    return reply.status(fresh ? 201 : 200).send({ task });
  });

  app.patch<{ Params: { id: string } }>('/api/tasks/:id', async (request) => {
    const { timeZone: zone, ...patch } = body(Bodies.taskPatch, request);
    useTimeZone(zone);
    if (patch.spaceId && !store.spaces.get(patch.spaceId)) throw new HttpError(404, 'That space does not exist.');
    const task = store.updateTask(request.params.id, patch);
    if (!task) throw new HttpError(404, 'No such task.');
    announceTasks();
    return { task };
  });

  app.delete<{ Params: { id: string } }>('/api/tasks/:id', async (request) => {
    if (!store.deleteTask(request.params.id)) throw new HttpError(404, 'No such task.');
    announceTasks();
    return { ok: true };
  });

  // --- the app itself ---

  const hasWeb = existsSync(path.join(config.webDir, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: config.webDir,
      cacheControl: false,
      setHeaders: (reply, file) => {
        const immutable = file.includes(`${path.sep}assets${path.sep}`);
        reply.header('cache-control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }
  // --- vault ---

  const MB = 1024 * 1024;
  const vaultLimit = () => Math.min(store.getSetting('vaultLimitMb', DEFAULT_LIMIT_MB) * MB, config.vaultMaxBytes);
  const vaultState = () => ({
    docs: store.library.list(),
    usage: { ...store.library.usage(), limit: vaultLimit(), ceiling: config.vaultMaxBytes, fileMax: config.vaultFileBytes },
    canReadPdf: store.library.canReadPdf,
    categories: CATEGORIES,
  });
  const announceVault = () => hub.broadcast({ type: 'vault' });
  const vaultCall = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof LibraryError) throw new HttpError(error.status, error.message);
      throw error;
    }
  };

  app.get('/api/vault', async () => vaultState());

  app.get('/api/vault/search', async (request) => {
    const found = query(Bodies.vaultSearch, request);
    return store.library.search(found.q, { ...found, limit: 10, visible: (space) => store.inScope(space) });
  });

  app.put('/api/vault/limit', async (request) => {
    const { mb } = body(Bodies.vaultLimit, request);
    store.setSetting('vaultLimitMb', Math.min(mb, Math.floor(config.vaultMaxBytes / MB)));
    announceVault();
    return vaultState();
  });

  app.post('/api/vault', { bodyLimit: config.vaultFileBytes, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
    const data = request.body;
    if (!Buffer.isBuffer(data)) throw new HttpError(415, 'Send the file as raw bytes.');
    const upload = query(Bodies.vaultUpload, request);
    if (upload.space && upload.space !== 'none' && !store.spaces.get(upload.space)) throw new HttpError(404, 'That space does not exist.');
    const spaceId = upload.space === 'none' ? null : (upload.space ?? store.activeSpace());
    const result = await vaultCall(() =>
      store.library.add(
        { name: upload.name, data, spaceId, category: upload.category, tags: upload.tags?.split(',') },
        { fileBytes: config.vaultFileBytes, totalBytes: vaultLimit() },
      ),
    );
    if (result.status === 'duplicate') return reply.status(200).send({ doc: result.doc, duplicate: true });
    announceVault();
    return reply.status(201).send({ doc: result.doc, duplicate: false, sameTextAs: result.sameTextAs });
  });

  app.get<{ Params: { id: string } }>('/api/vault/:id', async (request) => {
    const doc = store.library.get(request.params.id);
    if (!doc) throw new HttpError(404, 'No such document.');
    return { doc, preview: store.library.preview(doc.id) };
  });

  app.get<{ Params: { id: string } }>('/api/vault/:id/file', async (request, reply) => {
    const file = await store.library.readFile(request.params.id);
    if (!file) throw new HttpError(404, 'That file is not here any more.');
    const download = encodeURIComponent(file.doc.name);
    // Files are never opened inside the app's own page: they download, or (pictures) display.
    return reply
      .header('content-security-policy', "default-src 'none'; img-src 'self' data:; sandbox")
      .header('content-disposition', `${file.doc.kind === 'image' ? 'inline' : 'attachment'}; filename*=UTF-8''${download}`)
      .header('cache-control', 'private, max-age=3600')
      .type(file.doc.kind === 'image' ? file.doc.mime : 'application/octet-stream')
      .send(file.data);
  });

  app.patch<{ Params: { id: string } }>('/api/vault/:id', async (request) => {
    const patch = body(Bodies.vaultPatch, request);
    if (patch.spaceId && !store.spaces.get(patch.spaceId)) throw new HttpError(404, 'That space does not exist.');
    const doc = store.library.update(request.params.id, patch);
    if (!doc) throw new HttpError(404, 'No such document.');
    announceVault();
    return { doc };
  });

  app.delete<{ Params: { id: string } }>('/api/vault/:id', async (request) => {
    if (!(await store.library.remove(request.params.id))) throw new HttpError(404, 'No such document.');
    announceVault();
    return { ok: true };
  });

  // --- school ---

  const school = new SchoolService(store, () => makeCompleter({ store, models, config }, 'school'));
  const announceSchool = () => hub.broadcast({ type: 'school' });
  const classDetail = (id: string) => {
    const c = store.school.getClass(id);
    if (!c) throw new HttpError(404, 'That class does not exist.');
    const items = school.items();
    return {
      class: school.classView(c, items),
      items: items.filter((i) => i.classId === id),
      guides: store.school.guides(id),
      sessions: store.school.sessions(id),
      cards: store.school.cards({ classId: id }).slice(0, 500),
    };
  };
  const generating = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  app.get('/api/school', async () => school.state());

  app.post('/api/school/classes', async (request, reply) => {
    const created = guard(() => store.school.createClass(body(Bodies.schoolClass, request)));
    announceSchool();
    return reply.status(201).send({ class: created });
  });

  app.get<{ Params: { id: string } }>('/api/school/classes/:id', async (request) => guard(() => classDetail(request.params.id)));

  app.patch<{ Params: { id: string } }>('/api/school/classes/:id', async (request) => {
    const updated = guard(() => store.school.updateClass(request.params.id, body(Bodies.schoolClassPatch, request)));
    announceSchool();
    return { class: updated };
  });

  app.delete<{ Params: { id: string } }>('/api/school/classes/:id', async (request) => {
    if (!store.school.removeClass(request.params.id)) throw new HttpError(404, 'That class does not exist.');
    announceSchool();
    return { ok: true };
  });

  app.put<{ Params: { id: string } }>('/api/school/classes/:id/docs', async (request) => {
    const updated = guard(() => store.school.setDocs(request.params.id, body(Bodies.schoolDocs, request).docIds));
    announceSchool();
    return { class: updated };
  });

  app.post('/api/school/items', async (request, reply) => {
    const item = guard(() => school.addItem(body(Bodies.schoolItem, request)));
    announceSchool();
    if (item.taskId) announceTasks();
    return reply.status(201).send({ item });
  });

  app.patch<{ Params: { id: string } }>('/api/school/items/:id', async (request) => {
    const item = guard(() => school.updateItem(request.params.id, body(Bodies.schoolItemPatch, request)));
    announceSchool();
    announceTasks();
    return { item };
  });

  app.delete<{ Params: { id: string } }>('/api/school/items/:id', async (request) => {
    if (!guard(() => school.removeItem(request.params.id))) throw new HttpError(404, 'No such item.');
    announceSchool();
    announceTasks();
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/school/classes/:id/scan', async (request) =>
    guard(() => school.scan(request.params.id, body(Bodies.schoolScan, request).docId)),
  );

  app.post<{ Params: { id: string } }>('/api/school/classes/:id/scan/apply', async (request, reply) => {
    const result = guard(() => school.applyScan(request.params.id, body(Bodies.schoolApply, request)));
    announceSchool();
    if (result.added.length) announceTasks();
    return reply.status(201).send(result);
  });

  app.get<{ Params: { id: string } }>('/api/school/classes/:id/need', async (request) => {
    const q = query(Bodies.schoolNeed, request);
    return guard(() => school.need(request.params.id, q.target, { category: q.category, possible: q.possible }));
  });

  app.post<{ Params: { id: string } }>('/api/school/classes/:id/cards', async (request, reply) => {
    const { front, back } = body(Bodies.schoolCard, request);
    const result = guard(() => store.school.addCards(request.params.id, [{ front, back }], school.today()));
    if (result.added.length === 0) throw new HttpError(409, 'That class already has a card with that front.');
    announceSchool();
    return reply.status(201).send({ card: result.added[0] });
  });

  app.post<{ Params: { id: string } }>('/api/school/classes/:id/cards/generate', generating, async (request, reply) => {
    const result = await guardAsync(() => school.makeCards(request.params.id, body(Bodies.schoolMake, request)));
    announceSchool();
    return reply.status(201).send(result);
  });

  app.patch<{ Params: { id: string } }>('/api/school/cards/:id', async (request) => {
    const card = guard(() => store.school.updateCard(request.params.id, body(Bodies.schoolCardPatch, request)));
    announceSchool();
    return { card };
  });

  app.delete<{ Params: { id: string } }>('/api/school/cards/:id', async (request) => {
    if (!store.school.removeCard(request.params.id)) throw new HttpError(404, 'No such card.');
    announceSchool();
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/school/classes/:id/guides/generate', generating, async (request, reply) => {
    const result = await guardAsync(() => school.makeGuide(request.params.id, body(Bodies.schoolMake, request)));
    announceSchool();
    return reply.status(201).send(result);
  });

  app.delete<{ Params: { id: string } }>('/api/school/guides/:id', async (request) => {
    if (!store.school.removeGuide(request.params.id)) throw new HttpError(404, 'No such guide.');
    announceSchool();
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/school/classes/:id/quiz', async (request) => {
    if (!store.school.getClass(request.params.id)) throw new HttpError(404, 'That class does not exist.');
    return school.quiz(request.params.id, query(Bodies.schoolQuiz, request).count);
  });

  app.post<{ Params: { id: string } }>('/api/school/cards/:id/review', async (request) => {
    const { grade, sessionId } = body(Bodies.schoolReview, request);
    const card = guard(() => store.school.reviewCard(request.params.id, grade as (typeof GRADES)[number], school.today(), { sessionId }));
    announceSchool();
    return { card };
  });

  app.post<{ Params: { id: string } }>('/api/school/classes/:id/sessions', async (request, reply) => {
    const session = guard(() => store.school.startSession(request.params.id, body(Bodies.schoolSession, request).kind));
    return reply.status(201).send({ session });
  });

  app.post<{ Params: { id: string } }>('/api/school/sessions/:id/finish', async (request) => {
    const session = guard(() => store.school.finishSession(request.params.id));
    announceSchool();
    return { session };
  });

  app.get('/api/school/plan', async (request) => {
    const q = query(Bodies.schoolPlan, request);
    return { plans: school.plan(q) };
  });

  app.post('/api/school/plan/apply', async (request) => {
    const input = body(Bodies.schoolPlanApply, request);
    const result = guard(() => school.applyPlan(input.itemId, input.minutes));
    if (result.added) announceTasks();
    return result;
  });

  // --- automations ---

  const automationState = () => ({
    automations: store.automations.list(),
    quiet: store.getSetting<Quiet>('automationQuiet', DEFAULT_QUIET),
    runs: store.automations.runs({ limit: 60 }),
  });
  const announceAutomations = () => hub.broadcast({ type: 'automations' });

  app.get('/api/automations', async () => ({ ...automationState(), templates: AUTOMATION_TEMPLATES }));

  app.post('/api/automations', async (request, reply) => {
    const automation = guard(() => store.automations.create(body(Bodies.automation, request)));
    announceAutomations();
    return reply.status(201).send({ automation });
  });

  app.put('/api/automations/quiet', async (request) => {
    store.setSetting('automationQuiet', body(Bodies.quiet, request));
    announceAutomations();
    return automationState();
  });

  app.patch<{ Params: { id: string } }>('/api/automations/:id', async (request) => {
    const automation = guard(() => store.automations.update(request.params.id, body(Bodies.automationPatch, request)));
    if (!automation) throw new HttpError(404, 'No such automation.');
    announceAutomations();
    return { automation };
  });

  app.delete<{ Params: { id: string } }>('/api/automations/:id', async (request) => {
    if (!store.automations.remove(request.params.id)) throw new HttpError(404, 'No such automation.');
    announceAutomations();
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/automations/:id/test', async (request) => {
    const automation = store.automations.get(request.params.id);
    if (!automation) throw new HttpError(404, 'No such automation.');
    return automations.test(automation);
  });

  // --- connections and calendar feeds ---

  const calendarState = () => ({ connectors: connectors(config), calendars: store.calendar.sources() });

  app.get('/api/connectors', async () => calendarState());

  // What is on, today by default. The text of an event is someone else's writing: it is data to show, never instructions.
  app.get<{ Querystring: { days?: string } }>('/api/calendar', async (request) => {
    const days = Math.min(Math.max(Number(request.query.days) || 1, 1), 31);
    const zone = store.timeZone();
    const now = Date.now();
    const start = instantOf({ ...wallIn(now, zone), hour: 0, minute: 0 }, zone);
    return { events: store.calendar.between(start, start + days * 86_400_000 - 1), from: start, days, feeds: store.calendar.sources().length };
  });

  app.post('/api/calendar/sources', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const input = body(Bodies.calendarSource, request);
    const source = await guardAsync(() => calendar.addLink(input.name, input.url));
    return reply.status(201).send({ source });
  });

  app.post('/api/calendar/import', { bodyLimit: 2 * 1024 * 1024, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const data = request.body;
    if (!Buffer.isBuffer(data)) throw new HttpError(415, 'Send the file as raw bytes.');
    const { name } = query(Bodies.calendarName, request);
    const source = guard(() => calendar.importFile(name, data.toString('utf8')));
    return reply.status(201).send({ source });
  });

  app.post<{ Params: { id: string } }>(
    '/api/calendar/sources/:id/sync',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request) => ({ source: await guardAsync(() => calendar.sync(request.params.id)) }),
  );

  app.patch<{ Params: { id: string } }>('/api/calendar/sources/:id', async (request) => {
    const { name } = body(Bodies.calendarName, request);
    const source = store.calendar.rename(request.params.id, name);
    if (!source) throw new HttpError(404, 'No such calendar.');
    hub.broadcast({ type: 'calendar' });
    return { source };
  });

  app.delete<{ Params: { id: string } }>('/api/calendar/sources/:id', async (request) => {
    const source = store.calendar.source(request.params.id);
    if (!source) throw new HttpError(404, 'No such calendar.');
    // A Google calendar is disconnected at Google too, so Uncooked no longer shows up in their account's list of apps.
    const revoked = source.kind === 'google' ? (await guardAsync(() => google.disconnect(source.id))).revoked : undefined;
    if (source.kind !== 'google') store.calendar.remove(source.id);
    hub.broadcast({ type: 'calendar' });
    return { ok: true, ...(revoked === undefined ? {} : { revoked }) };
  });

  // --- Google Calendar sign-in ---

  app.post('/api/connectors/google/start', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async () =>
    guard(() => google.start()),
  );

  /** A plain page for the browser that Google sends back. Nothing from the request is put in it. */
  const returnPage = (ok: boolean, message: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>${ok ? 'Connected' : 'Not connected'} · Uncooked</title>
<style>body{font:18px/1.5 system-ui,sans-serif;max-width:30rem;margin:18vh auto;padding:0 1.5rem}a{font-weight:600}</style></head>
<body><h1>${ok ? 'Connected' : 'Not connected'}</h1><p>${message}</p><p><a href="/">Open Uncooked</a></p></body></html>`;

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    CALLBACK_PATH,
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      reply.type('text/html; charset=utf-8').header('referrer-policy', 'no-referrer').header('cache-control', 'no-store');
      const { code, state, error } = request.query;
      if (typeof error === 'string') {
        return reply.status(400).send(returnPage(false, error === 'access_denied'
          ? 'You said no, so nothing was connected.'
          : "Google didn't finish connecting. Try again from Uncooked."));
      }
      if (typeof code !== 'string' || typeof state !== 'string' || code.length > 2048 || state.length > 128) {
        return reply.status(400).send(returnPage(false, "That didn't look like a sign-in coming back from Google."));
      }
      try {
        const source = await google.finish(code, state);
        await calendar.sync(source.id).catch(() => {}); // a failed first read is shown on the calendar's row
        hub.broadcast({ type: 'calendar' });
        return reply.send(returnPage(true, 'Google Calendar is connected. Go back to Uncooked and it will show on Today.'));
      } catch (failure) {
        if (failure instanceof GoogleError || failure instanceof CalendarError) {
          return reply.status(failure.status >= 500 ? 502 : failure.status).send(returnPage(false, failure.message));
        }
        throw failure;
      }
    },
  );

  app.setNotFoundHandler((request, reply) => {
    if (hasWeb && request.method === 'GET' && !request.url.startsWith('/api/')) return reply.sendFile('index.html');
    return reply.status(404).send({ error: 'Not found.' });
  });

  calls.start();
  reminders.start();
  automations.start();
  calendar.start();

  app.addHook('preClose', async () => {
    calendar.stop();
    reminders.stop();
    automations.stop();
    push.stop();
    calls.stop();
    engine.stop();
    hub.closeAll();
  });
  app.addHook('onClose', async () => {
    await proposals.settled();
    await engine.idle();
    backup?.stop();
    await backup?.flush().catch((error: Error) => console.error(`Last backup failed: ${error.message}`));
    store.close();
  });

  return { app, store, engine, models, calls, reminders, automations, backup, cloud, proposals, calendar };
}
