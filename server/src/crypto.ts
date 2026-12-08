import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, scryptSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface Sealed {
  ciphertext: Buffer;
  iv: Buffer;
  tag: Buffer;
}

/** AES-256-GCM box for the API keys stored in the database. */
export class Vault {
  private readonly key: Buffer;

  constructor(dataDir: string, secret?: string) {
    if (secret) {
      this.key = scryptSync(secret, 'uncooked-vault-v1', 32);
      return;
    }
    const file = path.join(dataDir, 'secret.key');
    if (!existsSync(file)) writeFileSync(file, randomBytes(32), { mode: 0o600, flag: 'wx' });
    this.key = readFileSync(file);
    if (this.key.length !== 32) throw new Error(`${file} is damaged: expected 32 bytes`);
  }

  seal(plain: string): Sealed {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return { ciphertext, iv, tag: cipher.getAuthTag() };
  }

  open(box: Sealed): string {
    const decipher = createDecipheriv('aes-256-gcm', this.key, box.iv);
    decipher.setAuthTag(box.tag);
    return Buffer.concat([decipher.update(box.ciphertext), decipher.final()]).toString('utf8');
  }
}

export const hashToken = (value: string): string => createHash('sha256').update(value).digest('hex');

export const newToken = (): string => randomBytes(32).toString('base64url');

// No 0/O or 1/I, so codes are easy to read off one screen and type on another.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newPairCode(): string {
  const chars = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

export const normalizeCode = (value: string): string => value.toUpperCase().replace(/[^A-Z0-9]/g, '');
