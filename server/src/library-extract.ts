// Turns an uploaded file into plain text, page by page, without trusting anything in it.
// Pure: bytes in, text out. Nothing here touches the disk, the database or the network.
import { inflateRawSync } from 'node:zlib';
import { sniffImage } from './images.ts';

export type Kind = 'pdf' | 'docx' | 'txt' | 'md' | 'image';

export const KIND_NAMES: Record<Kind, string> = { pdf: 'PDF', docx: 'Word document', txt: 'Text file', md: 'Markdown', image: 'Image' };

export class ExtractError extends Error {}

/** Text of one page. DOCX, TXT and Markdown have no pages, so page is null. */
export interface Page {
  page: number | null;
  text: string;
}

/** Reads a PDF's text page by page. Supplied from outside because it needs a PDF library. */
export type PdfReader = (data: Buffer) => Promise<string[]>;

export const MAX_PAGES = 400;
export const MAX_CHARS = 1_500_000;
export const CHUNK_CHARS = 900;
/** The most a zipped file may grow to when opened, so a tiny file can't fill the memory. */
const MAX_UNZIPPED = 25 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 5000;

const ext = (name: string): string => /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';

/** What a file is, from its first bytes and its name together. null means "not something Vault reads". */
export function sniffKind(data: Buffer, name: string): { kind: Kind; mime: string } | null {
  if (data.length === 0) return null;
  const image = sniffImage(data);
  if (image) return { kind: 'image', mime: image };
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return { kind: 'pdf', mime: 'application/pdf' };
  if (data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04) {
    // Every .docx is a zip, but not every zip is a .docx: ask the zip itself.
    return ext(name) === 'docx' && hasEntry(data, 'word/document.xml')
      ? { kind: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }
      : null;
  }
  const e = ext(name);
  if (e === 'md' || e === 'markdown') return looksLikeText(data) ? { kind: 'md', mime: 'text/markdown' } : null;
  if (e === 'txt' || e === 'text') return looksLikeText(data) ? { kind: 'txt', mime: 'text/plain' } : null;
  return null;
}

function looksLikeText(data: Buffer): boolean {
  const head = data.subarray(0, 8192);
  return !head.includes(0);
}

// --- zip (just enough to read one file out of a .docx) ---

interface ZipEntry {
  name: string;
  method: number;
  compressed: number;
  size: number;
  offset: number;
}

function zipEntries(data: Buffer): ZipEntry[] {
  // The end-of-directory record sits within the last 64 KB.
  const from = Math.max(0, data.length - 22 - 0xffff);
  let end = -1;
  for (let i = data.length - 22; i >= from; i--) {
    if (data.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ExtractError('That file is damaged: it is not a complete Word document.');
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new ExtractError('That Word document is too unusual to read.');
  if (count > MAX_ZIP_ENTRIES) throw new ExtractError('That Word document has too many parts to be real.');
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== 0x02014b50) throw new ExtractError('That file is damaged: it is not a complete Word document.');
    const nameLength = data.readUInt16LE(at + 28);
    const extraLength = data.readUInt16LE(at + 30);
    const commentLength = data.readUInt16LE(at + 32);
    out.push({
      method: data.readUInt16LE(at + 10), compressed: data.readUInt32LE(at + 20), size: data.readUInt32LE(at + 24),
      offset: data.readUInt32LE(at + 42), name: data.toString('utf8', at + 46, at + 46 + nameLength),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return out;
}

function hasEntry(data: Buffer, name: string): boolean {
  try {
    return zipEntries(data).some((e) => e.name === name);
  } catch {
    return false;
  }
}

function readEntry(data: Buffer, entry: ZipEntry): Buffer {
  if (entry.size > MAX_UNZIPPED) throw new ExtractError('That Word document opens up far too large to be real, so I did not read it.');
  const local = entry.offset;
  if (local + 30 > data.length || data.readUInt32LE(local) !== 0x04034b50) throw new ExtractError('That file is damaged: it is not a complete Word document.');
  const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
  const raw = data.subarray(start, start + entry.compressed);
  if (entry.method === 0) return raw;
  if (entry.method !== 8) throw new ExtractError('That Word document uses a compression I do not read.');
  try {
    // maxOutputLength is the real guard: the size in the header is only what the file claims.
    return inflateRawSync(raw, { maxOutputLength: MAX_UNZIPPED });
  } catch {
    throw new ExtractError('That Word document is damaged or opens up far too large to be real.');
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, body: string) => {
    if (body[0] === '#') {
      const code = body[1]!.toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[body.toLowerCase()] ?? all;
  });

function docxText(data: Buffer): string {
  const entry = zipEntries(data).find((e) => e.name === 'word/document.xml');
  if (!entry) throw new ExtractError('That is not a Word document I can read.');
  const xml = readEntry(data, entry).toString('utf8');
  return decodeEntities(
    xml
      .replace(/<w:tab\s*\/>/g, '\t')
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/w:tc>/g, '\t')
      .replace(/<\/w:tr>/g, '\n')
      // Text sits in <w:t>; everything else (formatting, drawings, field codes) is not text.
      .replace(/<w:instrText[^>]*>[\s\S]*?<\/w:instrText>/g, '')
      .replace(/<(?!\/?w:t[ >/])[^>]*>/g, '')
      .replace(/<\/?w:t[^>]*>/g, ''),
  );
}

// --- cleaning, pages, chunks ---

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁦-⁩﻿]/g;

/** Tidy text: one kind of newline, no hidden characters, no runs of blank lines or spaces. */
export function clean(text: string): string {
  return text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function plainText(data: Buffer): string {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(data);
  const broken = (text.match(/�/g) ?? []).length;
  if (broken > Math.max(8, text.length * 0.01)) throw new ExtractError('That file is not plain text I can read.');
  return text;
}

/** Text from a file, as pages. An image has none: it needs its text read by the model (see Vault). */
export async function extractPages(kind: Kind, data: Buffer, readPdf?: PdfReader): Promise<Page[]> {
  let pages: Page[];
  if (kind === 'image') return [];
  if (kind === 'pdf') {
    if (!readPdf) throw new ExtractError('This server cannot read PDF text yet. The file is saved and can be found by name and tag.');
    let texts: string[];
    try {
      texts = await readPdf(data);
    } catch {
      throw new ExtractError('I could not read that PDF. It may be damaged or locked with a password.');
    }
    if (texts.length > MAX_PAGES) throw new ExtractError(`That PDF has ${texts.length} pages, and ${MAX_PAGES} is the most I read.`);
    pages = texts.map((text, i) => ({ page: i + 1, text }));
  } else if (kind === 'docx') {
    pages = [{ page: null, text: docxText(data) }];
  } else {
    pages = [{ page: null, text: plainText(data) }];
  }
  const cleaned = pages.map((p) => ({ page: p.page, text: clean(p.text) })).filter((p) => p.text.length > 0);
  const total = cleaned.reduce((sum, p) => sum + p.text.length, 0);
  if (total > MAX_CHARS) throw new ExtractError('That file has more text than Vault keeps for one document.');
  return cleaned;
}

export interface Piece {
  ord: number;
  page: number | null;
  text: string;
}

/** Cuts pages into pieces of about CHUNK_CHARS, at paragraph and sentence ends where it can. A piece never spans two pages. */
export function chunkPages(pages: Page[], size = CHUNK_CHARS): Piece[] {
  const pieces: Piece[] = [];
  for (const { page, text } of pages) {
    let current = '';
    const flush = () => {
      if (current.trim()) pieces.push({ ord: pieces.length, page, text: current.trim() });
      current = '';
    };
    for (const paragraph of text.split(/\n{2,}/)) {
      if (paragraph.length > size) {
        flush();
        for (const part of splitLong(paragraph, size)) {
          current = part;
          flush();
        }
        continue;
      }
      if (current && current.length + paragraph.length + 2 > size) flush();
      current = current ? `${current}\n\n${paragraph}` : paragraph;
    }
    flush();
  }
  return pieces;
}

function splitLong(text: string, size: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const window = rest.slice(0, size);
    const sentence = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! '), window.lastIndexOf('\n'));
    const space = window.lastIndexOf(' ');
    const cut = sentence > size * 0.5 ? sentence + 1 : space > size * 0.5 ? space : size;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}
