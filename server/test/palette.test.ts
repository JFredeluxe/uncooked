import { describe, expect, it } from 'vitest';
import { rank, score } from '../src/palette.ts';

const items = [
  { label: 'Today' },
  { label: 'List' },
  { label: 'School' },
  { label: 'API keys and models', keywords: 'settings setup mistral openrouter', group: 'Settings' },
  { label: 'Devices', keywords: 'settings pair phone sync', group: 'Settings' },
  { label: 'Call Lyra', keywords: 'phone voice' },
  { label: 'Lock in', keywords: 'focus timer' },
  { label: 'Switch to space: School' },
];

describe('command palette ranking', () => {
  it('keeps the order it was given when nothing is typed', () => {
    expect(rank('', items).map((i) => i.label)).toEqual(items.map((i) => i.label));
    expect(rank('   ', items)).toHaveLength(items.length);
  });

  it('puts an exact or starting match first', () => {
    expect(rank('school', items).map((i) => i.label)).toEqual(['School', 'Switch to space: School']);
    expect(rank('lo', items)[0]!.label).toBe('Lock in');
  });

  it('matches the start of each word, so a few letters are enough', () => {
    expect(rank('ap ke', items)[0]!.label).toBe('API keys and models');
    expect(rank('sw sch', items)[0]!.label).toBe('Switch to space: School');
  });

  it('finds things by the words people think of, not only the label', () => {
    expect(rank('timer', items).map((i) => i.label)).toEqual(['Lock in']);
    expect(rank('phone', items).map((i) => i.label)).toEqual(['Devices', 'Call Lyra']);
    expect(rank('settings', items).map((i) => i.label)).toEqual(['API keys and models', 'Devices']);
  });

  it('ignores case and punctuation', () => {
    expect(rank('CALL, lyra!', items)[0]!.label).toBe('Call Lyra');
  });

  it('returns nothing for something that is not there', () => {
    expect(rank('zzz', items)).toEqual([]);
    expect(score('zzz', { label: 'Today' })).toBe(0);
  });

  it('keeps the original order between equal matches, and stops at the limit', () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ label: `Task ${i}` }));
    const found = rank('task', many, 10);
    expect(found).toHaveLength(10);
    expect(found.map((i) => i.label)).toEqual(many.slice(0, 10).map((i) => i.label));
  });
});
