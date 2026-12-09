// Reading a syllabus for dates and grading weights. No model is involved: this looks for
// dates and plain words like "exam" and "due", so it costs nothing, gives the same answer
// every time, and cannot be talked into anything by what the syllabus says. Everything it
// finds is a suggestion with its source line attached. Nothing is saved until the owner agrees.
import { injectionSigns } from './untrusted.ts';

export type ItemKind = 'assignment' | 'exam' | 'quiz' | 'project';
export const ITEM_KINDS: readonly ItemKind[] = ['assignment', 'exam', 'quiz', 'project'];

export interface Candidate {
  title: string;
  kind: ItemKind;
  /** YYYY-MM-DD. */
  date: string;
  /** "Syllabus.pdf, p. 3": where to look. */
  label: string;
  /** The line it came from. */
  quote: string;
  /** Already behind us, so it is off by default in the review. */
  past: boolean;
}

export interface WeightGuess {
  name: string;
  weight: number;
  label: string;
  quote: string;
}

export interface ScanResult {
  candidates: Candidate[];
  weights: WeightGuess[];
  /** Lines with a date that did not look like coursework (office hours, holidays, deadlines to drop). */
  skipped: number;
  /** Lines left out because they were written to give the assistant orders. */
  flagged: number;
  /** What the weights add up to, when there are any. */
  weightTotal: number | null;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
  nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const ORD = '(?:st|nd|rd|th)?';

// "October 14, 2026", "Oct 14", "Oct. 14th"
const MONTH_FIRST = new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})${ORD}\\b(?:\\s*,?\\s*(\\d{4}))?`, 'gi');
// "14 October 2026", "14th Oct"
const DAY_FIRST = new RegExp(`\\b(\\d{1,2})${ORD}\\s+(?:of\\s+)?${MONTH}\\b\\.?(?:\\s*,?\\s*(\\d{4}))?`, 'gi');
// "10/14", "10/14/26". Dashes are not read ("chapters 3-4" is not March 4), except in the ISO form below.
const NUMERIC = /(?<![\d/.-])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])/g;
// "2026-10-14"
const ISO = /(?<![\d-])(\d{4})-(\d{1,2})-(\d{1,2})(?![\d-])/g;

interface Found { index: number; end: number; month: number; day: number; year: number | null }

const valid = (month: number, day: number): boolean => month >= 1 && month <= 12 && day >= 1 && day <= 31;

function datesIn(line: string, dayFirst: boolean): Found[] {
  const out: Found[] = [];
  const take = (found: Found) => {
    if (!valid(found.month, found.day)) return;
    if (out.some((o) => found.index < o.end && o.index < found.end)) return;
    out.push(found);
  };
  for (const m of line.matchAll(MONTH_FIRST)) {
    take({ index: m.index, end: m.index + m[0].length, month: MONTHS[m[1]!.toLowerCase()]!, day: Number(m[2]), year: m[3] ? Number(m[3]) : null });
  }
  for (const m of line.matchAll(DAY_FIRST)) {
    take({ index: m.index, end: m.index + m[0].length, month: MONTHS[m[2]!.toLowerCase()]!, day: Number(m[1]), year: m[3] ? Number(m[3]) : null });
  }
  for (const m of line.matchAll(ISO)) {
    take({ index: m.index, end: m.index + m[0].length, month: Number(m[2]), day: Number(m[3]), year: Number(m[1]) });
  }
  for (const m of line.matchAll(NUMERIC)) {
    let a = Number(m[1]);
    let b = Number(m[2]);
    // 14/10 can only be day first. 3/4 follows the setting.
    const swap = a > 12 || (dayFirst && b <= 12);
    if (swap) [a, b] = [b, a];
    const year = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : null;
    take({ index: m.index, end: m.index + m[0].length, month: a, day: b, year });
  }
  return out.sort((x, y) => x.index - y.index);
}

const pad = (n: number) => String(n).padStart(2, '0');
const realDate = (y: number, m: number, d: number): boolean => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

/**
 * A date with no year is read as the nearest one that makes sense: this year, unless
 * that was a long time ago, which means it is meant for next year (a January term
 * scanned in December).
 */
function settle(found: Found, today: string): string | null {
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  let year = found.year ?? ty;
  if (found.year === null) {
    const back = Date.UTC(ty, tm - 1, td) - Date.UTC(year, found.month - 1, found.day);
    if (back > 120 * 86_400_000) year += 1;
  }
  return realDate(year, found.month, found.day) ? `${year}-${pad(found.month)}-${pad(found.day)}` : null;
}

const NOT_WORK = /\b(no class(?:es)?|holiday|break|office hours?|withdraw(?:al)?|drop(?:ping)? (?:the |a )?(?:class|course)|last day to|registration|campus closed|recess|reading day)\b/i;

const KINDS: [ItemKind, RegExp][] = [
  ['quiz', /\bquiz(?:zes)?\b/i],
  // Before exams, so a "final project" is a project.
  ['project', /\b(project|presentation|portfolio|capstone|poster)\b/i],
  ['exam', /\b(final exam|final|midterm|mid-term|exam|examination|test)\b/i],
  ['assignment', /\b(due|assignment|homework|hw ?\d*|essay|paper|report|lab|problem set|pset|reading response|worksheet|draft|submit|submission)\b/i],
];

const KIND_NAME: Record<ItemKind, string> = { exam: 'Exam', quiz: 'Quiz', project: 'Project', assignment: 'Assignment' };

function titleOf(line: string, found: Found[], kind: ItemKind): string {
  let title = line;
  for (const f of [...found].sort((a, b) => b.index - a.index)) title = title.slice(0, f.index) + ' ' + title.slice(f.end);
  title = title
    .replace(/\b(mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?\b\.?,?/gi, ' ')
    .replace(/\bweek\s*\d+\b/gi, ' ')
    .replace(/\b(?:due|on|by|at|before)\b\s*[:,-]?\s*$/i, ' ')
    .replace(/^[\s\-–—•*·|:,;)\]]+|[\s\-–—•*·|:,;([]+$/g, '')
    .replace(/\s*[|]\s*/g, ' - ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  title = title.replace(/^(?:due|on|by)\s*[:,-]?\s*/i, '').trim();
  if (title.length < 3) return KIND_NAME[kind];
  return title.length > 80 ? `${title.slice(0, 79).trimEnd()}…` : title;
}

const clip = (line: string, max = 160): string => {
  const flat = line.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

// Grading weights: "Homework 20%", "20% Homework", "Final exam: 30 percent".
const WEIGHT_AFTER = /([A-Za-z][A-Za-z &/'’]{1,40}?)\s*[:\-–—=(]*\s*(\d{1,3}(?:\.\d+)?)\s*(?:%|percent\b)/g;
const WEIGHT_BEFORE = /(\d{1,3}(?:\.\d+)?)\s*(?:%|percent\b)\s*[:\-–—=)]*\s*([A-Za-z][A-Za-z &/'’]{1,40})/g;
const NOT_A_WEIGHT_LINE = /\b(late|penalt|deduct|per day|per hour|loses?|lose|points? off|below|minimum|attendance policy)\b|\b[A-F][+-]?\s*[:=(]?\s*\d{2,3}\s*[-–]\s*\d{2,3}/i;
const LETTER = /^[a-f][+-]?$/i;

const tidyName = (raw: string): string =>
  raw
    .replace(/\b(?:of|is|are|counts?|worth|total|grade|final grade|the|your|each|will be|make up|makes up)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s&/'’]+|[\s&/'’]+$/g, '')
    .trim();

function weightsIn(line: string): { name: string; weight: number }[] {
  const out: { name: string; weight: number }[] = [];
  const add = (rawName: string, rawWeight: string) => {
    const name = tidyName(rawName);
    const weight = Number(rawWeight);
    if (name.length < 3 || LETTER.test(name) || !(weight > 0 && weight <= 100)) return;
    if (!out.some((o) => o.name.toLowerCase() === name.toLowerCase())) out.push({ name, weight });
  };
  for (const m of line.matchAll(WEIGHT_AFTER)) add(m[1]!, m[2]!);
  if (out.length === 0) for (const m of line.matchAll(WEIGHT_BEFORE)) add(m[2]!, m[1]!);
  return out;
}

export interface ScanOptions {
  docName: string;
  /** Today, YYYY-MM-DD. Decides which year a bare "Oct 14" means. */
  today: string;
  /** Read 3/4 as 3 April rather than March 4. */
  dayFirst?: boolean;
}

/** Looks through a document's pages and suggests the deadlines and grading weights it finds. */
export function scanSyllabus(pages: { page: number | null; text: string }[], options: ScanOptions): ScanResult {
  const candidates: Candidate[] = [];
  const weights: WeightGuess[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  let flagged = 0;

  for (const { page, text } of pages) {
    const label = page === null ? options.docName : `${options.docName}, p. ${page}`;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.length < 4 || line.length > 400) continue;

      const hasDate = datesIn(line, Boolean(options.dayFirst)).length > 0;
      const hasWeight = /(?:%|percent\b)/i.test(line);
      if (!hasDate && !hasWeight) continue;
      if (injectionSigns(line).length > 0) { flagged++; continue; }

      if (hasWeight && !hasDate && !NOT_A_WEIGHT_LINE.test(line) && weights.length < 12) {
        for (const w of weightsIn(line)) {
          if (weights.length >= 12 || weights.some((x) => x.name.toLowerCase() === w.name.toLowerCase())) continue;
          weights.push({ ...w, label, quote: clip(line) });
        }
      }
      if (!hasDate) continue;

      const found = datesIn(line, Boolean(options.dayFirst));
      if (NOT_WORK.test(line)) { skipped++; continue; }
      const kind = KINDS.find(([, pattern]) => pattern.test(line))?.[0];
      if (!kind) { skipped++; continue; }
      // The first date on the line is the one that matters. "Oct 14-16" means the 14th.
      const date = settle(found[0]!, options.today);
      if (!date) { skipped++; continue; }
      const title = titleOf(line, found, kind);
      const key = `${kind}|${title.toLowerCase()}|${date}`;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({ title, kind, date, label, quote: clip(line), past: date < options.today });
      if (candidates.length >= 80) break;
    }
  }
  candidates.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
  const total = weights.reduce((sum, w) => sum + w.weight, 0);
  return { candidates, weights, skipped, flagged, weightTotal: weights.length ? Math.round(total * 10) / 10 : null };
}
