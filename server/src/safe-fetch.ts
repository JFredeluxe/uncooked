// Fetching a calendar feed from an address the user typed in. The server must not be
// turned into a way to reach things only it can reach (its own network, the host's
// metadata service, another service in the same cluster), so the address is checked
// before the request AND the address the name resolves to is checked again at the
// moment of connecting. That second check is what stops a name that changes its answer.
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { isIP } from 'node:net';

export class FetchRefused extends Error {}

/** Addresses that are only meaningful inside a network: loopback, private, link-local, shared, multicast, reserved. */
export function isPrivateAddress(address: string): boolean {
  let ip = address.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) ip = mapped[1]!;
  if (isIP(ip) === 4) {
    const [a, b = 0] = ip.split('.').map(Number) as [number, number?];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || // shared address space (carrier-grade NAT)
      (a === 169 && b === 254) || // link-local, including cloud metadata services
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51) || (a === 203 && b === 0)
    );
  }
  if (isIP(ip) === 6) {
    if (ip === '::' || ip === '::1') return true;
    // URL parsing writes an IPv4-mapped address in hex ("::ffff:7f00:1"), which is still 127.0.0.1.
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
    if (hex) {
      const high = Number.parseInt(hex[1]!, 16);
      const low = Number.parseInt(hex[2]!, 16);
      return isPrivateAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    }
    const first = Number.parseInt(ip.split(':')[0] || '0', 16);
    return (
      (first & 0xfe00) === 0xfc00 || // unique local
      (first & 0xffc0) === 0xfe80 || // link-local
      (first & 0xff00) === 0xff00 || // multicast
      ip.startsWith('64:ff9b:') || ip.startsWith('2001:db8:')
    );
  }
  return true; // not an address at all: refuse rather than guess
}

/** Checks an address from the user, and gives back the one to use. */
export function checkFeedUrl(raw: string): URL {
  let text = raw.trim();
  // Calendar apps hand out webcal:// links, which are https underneath.
  if (/^webcals?:\/\//i.test(text)) text = text.replace(/^webcals?:/i, 'https:');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new FetchRefused("That doesn't look like a web address.");
  }
  if (url.protocol !== 'https:') throw new FetchRefused('Only https links work. Calendar apps give you one when you share a calendar.');
  if (url.username || url.password) throw new FetchRefused('Leave the username and password out of the address.');
  if (url.port && url.port !== '443') throw new FetchRefused('Only the standard https port is allowed.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.') && isIP(host) === 0) {
    throw new FetchRefused("That address points inside a private network, so the server won't open it.");
  }
  if (isIP(host) !== 0 && isPrivateAddress(host)) {
    throw new FetchRefused("That address points inside a private network, so the server won't open it.");
  }
  return url;
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** DNS lookup that refuses to hand back a private address. Used for the connection itself. */
export function guardedLookup(
  hostname: string, options: { all?: boolean; family?: number }, callback: LookupCallback,
  resolve: typeof dnsLookup = dnsLookup,
): void {
  resolve(hostname, { all: true, family: options.family ?? 0 }, (error, addresses) => {
    if (error) return callback(error, '');
    const list = addresses as LookupAddress[];
    if (list.length === 0 || list.some((a) => isPrivateAddress(a.address))) {
      return callback(Object.assign(new FetchRefused('That address points inside a private network, so the server won\'t open it.'), { code: 'EPRIVATE' }), '');
    }
    if (options.all) return callback(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
}

export interface FetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  redirects?: number;
}

/** Downloads a text file over https, with the checks above on every step. */
export async function fetchFeed(raw: string, options: FetchOptions = {}): Promise<string> {
  const { maxBytes = 2 * 1024 * 1024, timeoutMs = 10_000, redirects = 3 } = options;
  let url = checkFeedUrl(raw);
  for (let hop = 0; hop <= redirects; hop++) {
    const result = await once(url, maxBytes, timeoutMs);
    if (typeof result === 'string') return result;
    url = checkFeedUrl(new URL(result.location, url).toString());
  }
  throw new FetchRefused('That link sent me round in circles.');
}

function once(url: URL, maxBytes: number, timeoutMs: number): Promise<string | { location: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      { method: 'GET', lookup: guardedLookup as never, headers: { accept: 'text/calendar, text/plain;q=0.8, */*;q=0.5', 'user-agent': 'Uncooked calendar sync' }, timeout: timeoutMs },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume();
          return resolve({ location: response.headers.location });
        }
        if (status < 200 || status >= 300) {
          response.resume();
          return reject(new FetchRefused(status === 404 || status === 410 ? 'That calendar link no longer exists.' : `The calendar server said ${status}.`));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            req.destroy();
            return reject(new FetchRefused('That calendar is too big to read (over 2 MB).'));
          }
          chunks.push(chunk);
        });
        response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        response.on('error', reject);
      },
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new FetchRefused('The calendar server took too long to answer.'));
    });
    req.on('error', (error: NodeJS.ErrnoException) =>
      reject(error instanceof FetchRefused ? error : error.code === 'EPRIVATE' ? new FetchRefused("That address points inside a private network, so the server won't open it.") : new FetchRefused("Couldn't reach that calendar link.")),
    );
    req.end();
  });
}
