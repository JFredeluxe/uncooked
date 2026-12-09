// Ranking for the command palette. Pure, so it can be tested without a browser.

export interface Rankable {
  label: string;
  /** Extra words that should find it, such as "settings" for the API keys page. */
  keywords?: string;
  group?: string;
}

const normal = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Higher is a better match; 0 means it does not match. */
export function score(query: string, item: Rankable): number {
  const words = normal(query).split(' ').filter(Boolean);
  if (words.length === 0) return 1;
  const label = normal(item.label);
  const labelWords = label.split(' ');
  const extra = normal(`${item.keywords ?? ''} ${item.group ?? ''}`);
  const whole = words.join(' ');

  if (label === whole) return 100;
  if (label.startsWith(whole)) return 90;
  // Every typed word begins a word in the label ("ap key" finds "API keys").
  if (words.every((w) => labelWords.some((lw) => lw.startsWith(w)))) return 80;
  if (label.includes(whole)) return 60;
  const everywhere = `${label} ${extra}`;
  if (words.every((w) => everywhere.split(' ').some((x) => x.startsWith(w)))) return 40;
  if (words.every((w) => everywhere.includes(w))) return 20;
  return 0;
}

/** The items that match, best first. With nothing typed, everything stays in its own order. */
export function rank<T extends Rankable>(query: string, items: T[], limit = 40): T[] {
  return items
    .map((item, index) => ({ item, index, s: score(query, item) }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || a.index - b.index)
    .slice(0, limit)
    .map((r) => r.item);
}
