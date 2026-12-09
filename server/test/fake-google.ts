// A stand-in for Google's sign-in, token, revoke and calendar endpoints, so nothing real is touched.
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeEvent {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  attendees?: { self?: boolean; responseStatus?: string }[];
}

export interface FakeGoogle {
  baseUrl: string;
  /** What the app asked for, in order. */
  log: { method: string; path: string; body?: Record<string, string>; auth?: string }[];
  events: FakeEvent[];
  account: string;
  /** Make the next token calls behave badly. */
  mode: { refresh: 'ok' | 'invalid_grant' | 'busy'; exchange: 'ok' | 'no_refresh' | 'wrong_scope' | 'invalid_client'; api: 'ok' | 'stale_once' | 'always_stale' | 'forbidden' | 'busy' };
  pageSize: number;
  revoked: string[];
  /** The refresh token it handed out last. */
  lastRefresh: string;
  accessTokens: Set<string>;
  codes: Map<string, { verifierHash: string }>;
  close(): Promise<void>;
}

const readBody = (request: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let text = '';
    request.on('data', (chunk) => (text += chunk));
    request.on('end', () => resolve(text));
  });

export async function startFakeGoogle(options: { clientId: string; clientSecret: string }): Promise<FakeGoogle> {
  const fake = {
    log: [], events: [], account: 'me@example.com', pageSize: 250, revoked: [], lastRefresh: '',
    mode: { refresh: 'ok', exchange: 'ok', api: 'ok' }, accessTokens: new Set<string>(), codes: new Map(),
  } as unknown as FakeGoogle;
  const refreshTokens = new Set<string>();
  let staleSent = false;

  const server: Server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://fake');
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const body = request.method === 'POST' ? Object.fromEntries(new URLSearchParams(await readBody(request))) : undefined;
    const auth = request.headers.authorization;
    fake.log.push({ method: request.method ?? 'GET', path: url.pathname + url.search, body, auth });

    // The page a person would see at Google. It approves at once and sends them back.
    if (url.pathname === '/o/oauth2/v2/auth') {
      const redirect = url.searchParams.get('redirect_uri') ?? '';
      const state = url.searchParams.get('state') ?? '';
      const code = randomUUID();
      fake.codes.set(code, { verifierHash: url.searchParams.get('code_challenge') ?? '' });
      response.writeHead(302, { location: `${redirect}?code=${code}&state=${encodeURIComponent(state)}` });
      response.end();
      return;
    }

    if (url.pathname === '/token' && body) {
      if (body.client_id !== options.clientId || body.client_secret !== options.clientSecret || fake.mode.exchange === 'invalid_client') {
        return send(401, { error: 'invalid_client' });
      }
      if (body.grant_type === 'authorization_code') {
        const code = fake.codes.get(body.code ?? '');
        fake.codes.delete(body.code ?? '');
        const proof = createHash('sha256').update(body.code_verifier ?? '').digest('base64url');
        if (!code || code.verifierHash !== proof) return send(400, { error: 'invalid_grant' });
        const access = `access-${randomUUID()}`;
        fake.accessTokens.add(access);
        const refresh = `refresh-${randomUUID()}`;
        refreshTokens.add(refresh);
        fake.lastRefresh = refresh;
        return send(200, {
          access_token: access, expires_in: 3599, token_type: 'Bearer',
          scope: fake.mode.exchange === 'wrong_scope' ? 'openid' : 'https://www.googleapis.com/auth/calendar.readonly',
          ...(fake.mode.exchange === 'no_refresh' ? {} : { refresh_token: refresh }),
        });
      }
      if (body.grant_type === 'refresh_token') {
        if (fake.mode.refresh === 'busy') return send(503, { error: 'backend_error' });
        if (fake.mode.refresh === 'invalid_grant' || !refreshTokens.has(body.refresh_token ?? '')) return send(400, { error: 'invalid_grant' });
        const access = `access-${randomUUID()}`;
        fake.accessTokens.add(access);
        return send(200, { access_token: access, expires_in: 3599, token_type: 'Bearer' });
      }
      return send(400, { error: 'unsupported_grant_type' });
    }

    if (url.pathname === '/revoke' && body) {
      fake.revoked.push(body.token ?? '');
      refreshTokens.delete(body.token ?? '');
      return send(200, {});
    }

    if (url.pathname.startsWith('/calendar/v3/')) {
      const token = (auth ?? '').replace(/^Bearer /, '');
      if (!fake.accessTokens.has(token)) return send(401, { error: { code: 401 } });
      if (fake.mode.api === 'stale_once' && !staleSent) {
        staleSent = true;
        fake.accessTokens.delete(token);
        return send(401, { error: { code: 401 } });
      }
      if (fake.mode.api === 'always_stale') return send(401, { error: { code: 401 } });
      if (fake.mode.api === 'forbidden') return send(403, { error: { code: 403 } });
      if (fake.mode.api === 'busy') return send(503, {});
      if (url.pathname === '/calendar/v3/calendars/primary') return send(200, { id: fake.account, summary: fake.account });
      if (url.pathname === '/calendar/v3/calendars/primary/events') {
        const from = Date.parse(url.searchParams.get('timeMin') ?? '') || 0;
        const to = Date.parse(url.searchParams.get('timeMax') ?? '') || Infinity;
        const all = fake.events.filter((e) => {
          const at = Date.parse(e.start?.dateTime ?? `${e.start?.date}T00:00:00Z`);
          return Number.isNaN(at) || (at >= from - 86_400_000 && at <= to);
        });
        const offset = Number(url.searchParams.get('pageToken') ?? 0);
        const items = all.slice(offset, offset + fake.pageSize);
        const next = offset + fake.pageSize < all.length ? String(offset + fake.pageSize) : undefined;
        return send(200, { items, ...(next ? { nextPageToken: next } : {}) });
      }
    }
    send(404, { error: 'not here' });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return fake;
}
