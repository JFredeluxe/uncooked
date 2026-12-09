// The Today screen's numbers: progress, the week ahead, and what is next.
import { describe, expect, it } from 'vitest';
import { instantOf } from '../src/time.ts';
import { todayPlan, upNext, type TodayTask } from '../src/today.ts';

const NY = 'America/New_York';
const at = (y: number, m: number, d: number, h = 0, min = 0) => instantOf({ year: y, month: m, day: d, hour: h, minute: min }, NY);
// Wednesday 10 June 2026, 2 PM in New York.
const NOW = at(2026, 6, 10, 14);

let n = 0;
const task = (title: string, due: string | null = null, extra: Partial<TodayTask> = {}): TodayTask =>
  ({ id: `t${++n}`, title, due, done: false, doneAt: null, ...extra });
const plan = (tasks: TodayTask[], now = NOW) => todayPlan(tasks, { now, timeZone: NY });

describe('sorting into sections', () => {
  it('puts each task where it belongs, soonest first', () => {
    const p = plan([
      task('Late date', '2026-06-09'),
      task('Late time', '2026-06-10T09:00:00-04:00'),
      task('Tonight', '2026-06-10T21:00:00-04:00'),
      task('Today by date', '2026-06-10'),
      task('Tomorrow', '2026-06-11'),
      task('Next week', '2026-06-17'),
      task('Someday'),
    ]);
    const names = (s: keyof typeof p.sections) => p.sections[s].map((t) => t.title);
    expect(names('overdue')).toEqual(['Late date', 'Late time']);
    expect(names('today')).toEqual(['Tonight', 'Today by date']);
    expect(names('tomorrow')).toEqual(['Tomorrow']);
    expect(names('later')).toEqual(['Next week']);
    expect(names('undated')).toEqual(['Someday']);
  });

  it('ignores finished tasks, and judges days on the user\'s clock, not the server\'s', () => {
    const p = plan([task('Done', '2026-06-10', { done: true, doneAt: NOW - 1000 })]);
    expect(p.sections.today).toEqual([]);
    // 11 PM in New York is already the next day in UTC; it is still today for the user.
    const late = plan([task('Late night', '2026-06-10T23:30:00-04:00')], at(2026, 6, 10, 22, 45));
    expect(late.sections.today.map((t) => t.title)).toEqual(['Late night']);
    expect(late.sections.tomorrow).toEqual([]);
  });

  it('handles an empty list', () => {
    const p = plan([]);
    expect(p.progress).toEqual({ done: 0, total: 0 });
    expect(p.week.every((d) => d.count === 0)).toBe(true);
    expect(upNext(p, 5)).toEqual({ groups: [], more: 0 });
  });
});

describe('progress', () => {
  it('counts what was finished today against what is still on for today', () => {
    const p = plan([
      task('Finished', '2026-06-10', { done: true, doneAt: at(2026, 6, 10, 9) }),
      task('Finished late one', '2026-06-08', { done: true, doneAt: at(2026, 6, 10, 10) }),
      task('Still late', '2026-06-09'),
      task('Still today', '2026-06-10'),
      task('Tomorrow', '2026-06-11'),
      task('Finished yesterday', '2026-06-09', { done: true, doneAt: at(2026, 6, 9, 20) }),
    ]);
    expect(p.progress).toEqual({ done: 2, total: 4 });
  });

  it('is complete when nothing is left', () => {
    const p = plan([task('Finished', '2026-06-10', { done: true, doneAt: at(2026, 6, 10, 9) }), task('Next week', '2026-06-17')]);
    expect(p.progress).toEqual({ done: 1, total: 1 });
  });

  it('starts fresh after midnight on the user\'s clock', () => {
    const justAfter = at(2026, 6, 11, 0, 5);
    const p = plan([task('Finished last night', '2026-06-10', { done: true, doneAt: at(2026, 6, 10, 23, 50) })], justAfter);
    expect(p.progress).toEqual({ done: 0, total: 0 });
  });
});

describe('the week ahead', () => {
  it('lists seven days starting today, with counts', () => {
    const p = plan([
      task('A', '2026-06-10T18:00:00-04:00'),
      task('B', '2026-06-12'),
      task('C', '2026-06-12'),
      task('Too far', '2026-06-17'),
      task('Late', '2026-06-09'),
    ]);
    expect(p.week.map((d) => d.weekday)).toEqual(['Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue']);
    expect(p.week.map((d) => d.count)).toEqual([1, 0, 2, 0, 0, 0, 0]);
    expect(p.week[0]).toMatchObject({ date: '2026-06-10', today: true });
    expect(p.week.filter((d) => d.today)).toHaveLength(1);
  });

  it('rolls over months and the daylight saving change', () => {
    const p = plan([task('Spring', '2026-03-09')], at(2026, 3, 6, 10));
    expect(p.week.map((d) => d.date)).toEqual(['2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10', '2026-03-11', '2026-03-12']);
    expect(p.week[3]!.count).toBe(1);
    const end = plan([], at(2026, 12, 29, 10));
    expect(end.week.map((d) => d.date).at(-1)).toBe('2027-01-04');
  });
});

describe('what is next', () => {
  const tasks = [
    task('Late 1', '2026-06-08'), task('Late 2', '2026-06-09'), task('Today 1', '2026-06-10'),
    task('Tomorrow 1', '2026-06-11'), task('Later 1', '2026-06-20'), task('Whenever 1'),
  ];

  it('goes in order of urgency and says how many did not fit', () => {
    const { groups, more } = upNext(plan(tasks), 4);
    expect(groups.map((g) => [g.section, g.tasks.map((t) => t.title)])).toEqual([
      ['overdue', ['Late 1', 'Late 2']], ['today', ['Today 1']], ['tomorrow', ['Tomorrow 1']],
    ]);
    expect(more).toBe(2);
  });

  it('cuts a group in the middle when it has to', () => {
    const { groups, more } = upNext(plan(tasks), 1);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.tasks.map((t) => t.title)).toEqual(['Late 1']);
    expect(more).toBe(5);
  });

  it('reaches later and undated tasks when there is room, so the screen is never empty', () => {
    const { groups, more } = upNext(plan([task('Later 1', '2026-06-20'), task('Whenever 1')]), 6);
    expect(groups.map((g) => g.section)).toEqual(['later', 'undated']);
    expect(more).toBe(0);
  });
});
