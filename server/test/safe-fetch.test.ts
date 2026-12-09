import type { LookupAddress } from 'node:dns';
import { describe, expect, it } from 'vitest';
import { checkFeedUrl, FetchRefused, fetchFeed, guardedLookup, isPrivateAddress } from '../src/safe-fetch.ts';

describe('which addresses count as private', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '::ffff:a00:1', 'ff02::1',
  ])('%s is private', (address) => expect(isPrivateAddress(address)).toBe(true));

  it.each(['8.8.8.8', '93.184.216.34', '172.32.0.1', '100.63.255.255', '2606:4700:4700::1111', '::ffff:8.8.8.8', '::ffff:808:808'])(
    '%s is public', (address) => expect(isPrivateAddress(address)).toBe(false),
  );

  it('refuses something that is not an address', () => expect(isPrivateAddress('not-an-ip')).toBe(true));
});

describe('addresses people type in', () => {
  const refused = (text: string) => expect(() => checkFeedUrl(text)).toThrow(FetchRefused);

  it('accepts an https link and turns webcal into https', () => {
    expect(checkFeedUrl('https://calendar.example.edu/feed.ics?token=abc').hostname).toBe('calendar.example.edu');
    expect(checkFeedUrl('webcal://calendar.example.edu/feed.ics').protocol).toBe('https:');
    expect(checkFeedUrl('  webcals://calendar.example.edu/a.ics ').protocol).toBe('https:');
  });

  it('refuses anything that is not https', () => {
    refused('http://calendar.example.edu/feed.ics');
    refused('file:///etc/passwd');
    refused('ftp://example.com/a.ics');
    refused('javascript:alert(1)');
  });

  it('refuses the server\'s own network, in every way of writing it', () => {
    for (const text of [
      'https://localhost/a.ics', 'https://foo.localhost/a.ics', 'https://127.0.0.1/a.ics', 'https://[::1]/a.ics',
      'https://10.0.0.5/a.ics', 'https://169.254.169.254/latest/meta-data', 'https://192.168.0.1/', 'https://intranet/a.ics',
      'https://db.internal/a.ics', 'https://printer.local/a.ics', 'https://[::ffff:127.0.0.1]/', 'https://0x7f.1/',
    ]) refused(text);
  });

  it('refuses a username, a password and an odd port', () => {
    refused('https://user:pass@example.com/a.ics');
    refused('https://example.com:8443/a.ics');
  });

  it('refuses nonsense', () => {
    refused('');
    refused('hello');
  });
});

describe('the connection itself', () => {
  const answer = (...addresses: string[]): typeof import('node:dns').lookup =>
    ((_host: string, _options: unknown, done: (e: Error | null, a: LookupAddress[]) => void) =>
      done(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })))) as never;

  const run = (hostname: string, resolve: typeof import('node:dns').lookup, all = false) =>
    new Promise<{ error: Error | null; address: unknown }>((done) =>
      guardedLookup(hostname, { all }, (error, address) => done({ error, address }), resolve),
    );

  it('lets a public answer through', async () => {
    expect((await run('calendar.example.edu', answer('93.184.216.34'))).address).toBe('93.184.216.34');
    expect((await run('calendar.example.edu', answer('93.184.216.34'), true)).address).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('refuses a name that points at a private address, even when it also has a public one', async () => {
    expect((await run('evil.example.com', answer('127.0.0.1'))).error).toBeInstanceOf(FetchRefused);
    expect((await run('evil.example.com', answer('93.184.216.34', '10.0.0.1'))).error).toBeInstanceOf(FetchRefused);
    expect((await run('evil.example.com', answer('::1'))).error).toBeInstanceOf(FetchRefused);
  });

  it('refuses before connecting to a private address, with a message a person can read', async () => {
    await expect(fetchFeed('https://127.0.0.1/a.ics')).rejects.toThrow(/private network/);
    await expect(fetchFeed('http://example.com/a.ics')).rejects.toThrow(/https/);
  });
});
