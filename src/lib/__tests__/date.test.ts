import { describe, expect, it } from 'vitest';
import goldenStoreRaw from '../../../tests/fixtures/golden-store.json';
import {
  addDays,
  diffDays,
  formatDurationSecs,
  formatFocusHours,
  habitBestStreak,
  habitCountOn,
  habitCoverage,
  habitHit,
  habitIsScheduled,
  habitIsSkipped,
  habitStreak,
  habitTotalFocus,
  habitWeekHits,
  isoWeekday,
  lastNDays,
  parseDateStr,
  repeatLabel,
  taskPriority,
  taskSpan,
  taskSpanStr,
  taskStage,
  taskTags,
  toDateStr,
  weekOf,
} from '../date';
import type { Habit, StoreData, Task } from '../types';

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 1,
    title: '测试任务',
    notes: '',
    done: false,
    created: 0,
    updated: 0,
    completed: null,
    order: 1,
    fields: {},
    subtasks: [],
    repeat: null,
    focus_mins: 0,
    ...overrides,
  };
}

function makeHabit(overrides: Partial<Habit> = {}): Habit {
  return {
    id: 1,
    name: '测试习惯',
    marks: [],
    created: 0,
    archived: false,
    ended: null,
    order: 1,
    weekly: 0,
    daily_target: 1,
    counts: {},
    notes: {},
    focus_mins: {},
    ...overrides,
  };
}

describe('parseDateStr', () => {
  it('parses valid YYYY-MM-DD strings including trimmed whitespace', () => {
    const d = parseDateStr(' 2026-03-16 ');
    expect(d).not.toBeNull();
    expect(d!.getFullYear()).toBe(2026);
    expect(d!.getMonth()).toBe(2); // 0-indexed March
    expect(d!.getDate()).toBe(16);
    expect(toDateStr(d!)).toBe('2026-03-16');
  });

  it('handles leap day correctly for leap and non-leap years', () => {
    expect(parseDateStr('2024-02-29')).not.toBeNull();
    expect(toDateStr(parseDateStr('2024-02-29')!)).toBe('2024-02-29');
    expect(parseDateStr('2026-02-29')).toBeNull();
    expect(parseDateStr('2000-02-29')).not.toBeNull();
    expect(parseDateStr('1900-02-29')).toBeNull();
  });

  it('rejects null, empty, malformed, and out-of-range dates', () => {
    expect(parseDateStr(null)).toBeNull();
    expect(parseDateStr(undefined)).toBeNull();
    expect(parseDateStr('')).toBeNull();
    expect(parseDateStr('2026/03/16')).toBeNull();
    expect(parseDateStr('2026-3-6')).toBeNull();
    expect(parseDateStr('2026-03-16T10:00:00Z')).toBeNull();
    expect(parseDateStr('2026-00-10')).toBeNull();
    expect(parseDateStr('2026-13-01')).toBeNull();
    expect(parseDateStr('2026-04-31')).toBeNull();
    expect(parseDateStr('not-a-date')).toBeNull();
  });
});

describe('diffDays & date arithmetic', () => {
  it('computes signed day differences accurately across month, year, and leap boundaries', () => {
    const a = parseDateStr('2026-03-16')!;
    const b = parseDateStr('2026-03-16')!;
    expect(diffDays(a, b)).toBe(0);
    expect(diffDays(parseDateStr('2026-03-20')!, a)).toBe(4);
    expect(diffDays(parseDateStr('2026-03-10')!, a)).toBe(-6);

    // Non-leap vs leap year Feb -> Mar
    expect(diffDays(parseDateStr('2026-03-01')!, parseDateStr('2026-02-28')!)).toBe(1);
    expect(diffDays(parseDateStr('2024-03-01')!, parseDateStr('2024-02-28')!)).toBe(2);

    // Cross-year boundary
    expect(diffDays(parseDateStr('2027-01-01')!, parseDateStr('2026-01-01')!)).toBe(365);
    expect(diffDays(parseDateStr('2025-01-01')!, parseDateStr('2024-01-01')!)).toBe(366);
  });

  it('remains immune to daylight saving transitions via UTC calendar dates', () => {
    // Covers spring-forward and fall-back weeks in northern hemisphere timezones
    expect(diffDays(parseDateStr('2026-03-10')!, parseDateStr('2026-03-07')!)).toBe(3);
    expect(diffDays(parseDateStr('2026-11-03')!, parseDateStr('2026-10-31')!)).toBe(3);
  });

  it('computes addDays, weekOf, and lastNDays consistently', () => {
    const mon = parseDateStr('2026-03-16')!;
    expect(toDateStr(addDays(mon, -1))).toBe('2026-03-15');
    expect(toDateStr(addDays(mon, 16))).toBe('2026-04-01');

    const week = weekOf(parseDateStr('2026-03-19')!).map(toDateStr);
    expect(week).toEqual([
      '2026-03-16',
      '2026-03-17',
      '2026-03-18',
      '2026-03-19',
      '2026-03-20',
      '2026-03-21',
      '2026-03-22',
    ]);

    const last3 = lastNDays(mon, 3).map(toDateStr);
    expect(last3).toEqual(['2026-03-14', '2026-03-15', '2026-03-16']);
  });
});

describe('isoWeekday', () => {
  it('maps Monday=1 through Sunday=7', () => {
    expect(isoWeekday(parseDateStr('2026-03-16')!)).toBe(1); // Mon
    expect(isoWeekday(parseDateStr('2026-03-17')!)).toBe(2); // Tue
    expect(isoWeekday(parseDateStr('2026-03-18')!)).toBe(3); // Wed
    expect(isoWeekday(parseDateStr('2026-03-19')!)).toBe(4); // Thu
    expect(isoWeekday(parseDateStr('2026-03-20')!)).toBe(5); // Fri
    expect(isoWeekday(parseDateStr('2026-03-21')!)).toBe(6); // Sat
    expect(isoWeekday(parseDateStr('2026-03-22')!)).toBe(7); // Sun
  });
});

describe('taskSpan & taskStage', () => {
  const ref = parseDateStr('2026-03-16')!;

  it('computes spans for single-date, multi-day, inverted, and unscheduled tasks', () => {
    expect(taskSpan(makeTask())).toBeNull();
    expect(taskSpanStr(makeTask({ fields: { due: '2026-03-16' } }))).toEqual([
      '2026-03-16',
      '2026-03-16',
    ]);
    expect(taskSpanStr(makeTask({ fields: { start: '2026-03-14' } }))).toEqual([
      '2026-03-14',
      '2026-03-14',
    ]);
    expect(
      taskSpanStr(makeTask({ fields: { start: '2026-03-16', due: '2026-03-19' } }))
    ).toEqual(['2026-03-16', '2026-03-19']);
    // Inverted start > due is normalized to [lo, hi]
    expect(
      taskSpanStr(makeTask({ fields: { start: '2026-03-20', due: '2026-03-15' } }))
    ).toEqual(['2026-03-15', '2026-03-20']);
    // Invalid strings are ignored
    expect(taskSpan(makeTask({ fields: { start: 'bad', due: '2026-02-30' } }))).toBeNull();
  });

  it('classifies taskStage accurately relative to reference date', () => {
    expect(taskStage(makeTask(), ref)).toBe('unscheduled');
    expect(taskStage(makeTask({ fields: { due: '2026-03-15' } }), ref)).toBe('overdue');
    expect(
      taskStage(makeTask({ fields: { start: '2026-03-10', due: '2026-03-15' } }), ref)
    ).toBe('overdue');

    // Single-day due today
    expect(taskStage(makeTask({ fields: { due: '2026-03-16' } }), ref)).toBe('today');
    // Multi-day spanning across today (start < ref < due)
    expect(
      taskStage(makeTask({ fields: { start: '2026-03-14', due: '2026-03-18' } }), ref)
    ).toBe('today');
    // Multi-day starting today
    expect(
      taskStage(makeTask({ fields: { start: '2026-03-16', due: '2026-03-18' } }), ref)
    ).toBe('today');
    // Multi-day ending today
    expect(
      taskStage(makeTask({ fields: { start: '2026-03-14', due: '2026-03-16' } }), ref)
    ).toBe('today');

    // Future start or due
    expect(taskStage(makeTask({ fields: { due: '2026-03-17' } }), ref)).toBe('later');
    expect(
      taskStage(makeTask({ fields: { start: '2026-03-17', due: '2026-03-20' } }), ref)
    ).toBe('later');
  });

  it('extracts priority, tags, and repeat labels cleanly', () => {
    expect(taskPriority(makeTask({ fields: { priority: '高' } }))).toBe('高');
    expect(taskPriority(makeTask({ fields: { priority: 'invalid' } }))).toBe('');
    expect(taskTags(makeTask({ fields: { tags: ['CI', '', '发布'] } }))).toEqual(['CI', '发布']);
    expect(taskTags(makeTask({ fields: { tags: '工程, 复盘 , ' } }))).toEqual(['工程', '复盘']);
    expect(repeatLabel('monthly', null)).toBe('每月');
    expect(repeatLabel(null, { kind: 'every_n_days', days: 3 })).toBe('每 3 天');
    expect(repeatLabel(null, { kind: 'custom_weekdays', days: [1, 3, 5] })).toBe('每一、三、五');
  });
});

describe('habitStreak, habitBestStreak & habitCoverage', () => {
  const ref = parseDateStr('2026-03-16')!; // Monday

  it('counts current streak when today is hit or pending (yesterday hit)', () => {
    const hToday = makeHabit({
      marks: ['2026-03-14', '2026-03-15', '2026-03-16'],
    });
    expect(habitStreak(hToday, ref)).toBe(3);

    // Not checked in today yet, but checked in yesterday -> streak still alive
    const hYesterday = makeHabit({
      marks: ['2026-03-13', '2026-03-14', '2026-03-15'],
    });
    expect(habitStreak(hYesterday, ref)).toBe(3);

    // Missed yesterday and today -> streak is 0
    const hBroken = makeHabit({
      marks: ['2026-03-12', '2026-03-13', '2026-03-14'],
    });
    expect(habitStreak(hBroken, ref)).toBe(0);
  });

  it('preserves streak across unscheduled days and explicit skips', () => {
    // Mon/Wed/Fri schedule; skipped Wed 2026-03-11
    const h = makeHabit({
      schedule_days: [1, 3, 5],
      marks: ['2026-03-06', '2026-03-09', '2026-03-13', '2026-03-16'],
      skips: ['2026-03-11'],
    });
    expect(habitIsScheduled(h, parseDateStr('2026-03-16')!)).toBe(true); // Mon
    expect(habitIsScheduled(h, parseDateStr('2026-03-17')!)).toBe(false); // Tue
    expect(habitIsSkipped(h, '2026-03-11')).toBe(true);
    expect(habitStreak(h, ref)).toBe(4);
    expect(habitBestStreak(h)).toBe(4);

    // Removing the skip on Wed 2026-03-11 breaks the streak at 2 (Mar 13 + Mar 16)
    const hNoSkip = { ...h, skips: [] };
    expect(habitStreak(hNoSkip, ref)).toBe(2);
    expect(habitBestStreak(hNoSkip)).toBe(2);
  });

  it('handles skip on a daily habit without breaking current or best streak', () => {
    const h = makeHabit({
      marks: ['2026-03-12', '2026-03-13', '2026-03-15', '2026-03-16'],
      skips: ['2026-03-14'],
    });
    expect(habitStreak(h, ref)).toBe(4);
    expect(habitBestStreak(h)).toBe(4);
  });

  it('computes habitBestStreak over multiple historical runs and unsorted marks', () => {
    expect(habitBestStreak(makeHabit())).toBe(0);
    expect(habitBestStreak(makeHabit({ marks: ['2026-03-16'] }))).toBe(1);

    const h = makeHabit({
      // Run 1: 4 days (Mar 1..4), gap Mar 5, Run 2: 2 days (Mar 6..7)
      marks: ['2026-03-07', '2026-03-02', '2026-03-01', '2026-03-04', '2026-03-03', '2026-03-06'],
    });
    expect(habitBestStreak(h)).toBe(4);
  });

  it('terminates safely via restGuard when marks are empty and days are skipped/unscheduled', () => {
    // Only scheduled on day 99 (impossible weekday) -> restGuard exits loop cleanly with 0
    const h = makeHabit({ schedule_days: [99] });
    expect(habitStreak(h, ref)).toBe(0);
  });

  it('computes habitCoverage across empty, contiguous, and gapped ranges', () => {
    expect(habitCoverage(makeHabit())).toBe(0);
    expect(habitCoverage(makeHabit({ marks: ['2026-03-16'] }))).toBe(1);
    expect(
      habitCoverage(makeHabit({ marks: ['2026-03-14', '2026-03-15', '2026-03-16'] }))
    ).toBe(1);
    // 3 marks over a 5-day inclusive span (Mar 10 .. Mar 14)
    expect(
      habitCoverage(makeHabit({ marks: ['2026-03-10', '2026-03-12', '2026-03-14'] }))
    ).toBeCloseTo(3 / 5, 6);
  });
});

describe('formatDurationSecs & formatFocusHours', () => {
  it('formats countdown/stopwatch seconds into MM:SS or H:MM:SS', () => {
    expect(formatDurationSecs(0)).toBe('00:00');
    expect(formatDurationSecs(-5)).toBe('00:00');
    expect(formatDurationSecs(9)).toBe('00:09');
    expect(formatDurationSecs(65.9)).toBe('01:05');
    expect(formatDurationSecs(1500)).toBe('25:00');
    expect(formatDurationSecs(3599)).toBe('59:59');
    expect(formatDurationSecs(3600)).toBe('1:00:00');
    expect(formatDurationSecs(3661)).toBe('1:01:01');
    expect(formatDurationSecs(36000)).toBe('10:00:00');
  });

  it('formats focus minutes into concise human hours/minutes', () => {
    expect(formatFocusHours(0)).toBe('0m');
    expect(formatFocusHours(25)).toBe('25m');
    expect(formatFocusHours(59)).toBe('59m');
    expect(formatFocusHours(60)).toBe('1h');
    expect(formatFocusHours(90)).toBe('1h 30m');
    expect(formatFocusHours(120)).toBe('2h');
    expect(formatFocusHours(140)).toBe('2h 20m');
  });
});

describe('golden-store.json fixture validation & analytics', () => {
  const store = goldenStoreRaw as unknown as StoreData;
  const ref = parseDateStr('2026-03-16')!; // Monday

  it('conforms to Schema 5 structure and relational integrity', () => {
    expect(store.schema).toBe(5);
    expect(store.next_id).toBeGreaterThan(Math.max(...store.tasks.map((t) => t.id)));
    expect(store.next_habit_id).toBeGreaterThan(Math.max(...store.habits.map((h) => h.id)));

    const projectIds = new Set(store.projects.map((p) => p.id));
    expect(projectIds.size).toBe(3);
    for (const t of store.tasks) {
      if (t.project_id) {
        expect(projectIds.has(t.project_id)).toBe(true);
      }
    }

    expect(store.focus_sessions).toHaveLength(3);
    expect(store.focus_sessions.reduce((sum, s) => sum + s.duration_mins, 0)).toBe(80);
  });

  it('computes task spans, stages, subtasks, tags, and recurrence metadata accurately', () => {
    const byId = new Map(store.tasks.map((t) => [t.id, t]));

    // Task 1: multi-day weekly recurring (Mar 16 - Mar 18)
    const weeklySpanTask = byId.get(1)!;
    expect(weeklySpanTask.repeat).toBe('weekly');
    expect(taskSpanStr(weeklySpanTask)).toEqual(['2026-03-16', '2026-03-18']);
    expect(taskStage(weeklySpanTask, ref)).toBe('today');

    // Task 2: monthly 31st recurring task (Jan 31, overdue relative to Mar 16)
    const monthly31 = byId.get(2)!;
    expect(monthly31.repeat).toBe('monthly');
    expect(monthly31.repeat_anchor_day).toBe(31);
    expect(taskSpanStr(monthly31)).toEqual(['2026-01-31', '2026-01-31']);
    expect(taskStage(monthly31, ref)).toBe('overdue');

    // Task 3: due_time + subtasks + tags
    const richTask = byId.get(3)!;
    expect(richTask.due_time).toBe('18:30');
    expect(richTask.subtasks).toHaveLength(3);
    expect(richTask.subtasks.filter((s) => s.done)).toHaveLength(2);
    expect(taskTags(richTask)).toEqual(['发布', 'CI', '跨端']);
    expect(taskPriority(richTask)).toBe('高');
    expect(taskStage(richTask, ref)).toBe('today');

    // Task 4: future custom_weekdays task
    const futureTask = byId.get(4)!;
    expect(taskStage(futureTask, ref)).toBe('later');
    expect(repeatLabel(futureTask.repeat, futureTask.repeat_extra)).toBe('每一、三、五');

    // Task 5: unscheduled
    expect(taskStage(byId.get(5)!, ref)).toBe('unscheduled');
  });

  it('computes analytics across normal, counter, scheduled+skips, and archived habits', () => {
    const byId = new Map(store.habits.map((h) => [h.id, h]));

    // Habit 1: normal daily habit
    const normal = byId.get(1)!;
    expect(normal.daily_target).toBe(1);
    expect(habitHit(normal, '2026-03-16')).toBe(true);
    expect(habitStreak(normal, ref)).toBe(3);
    expect(habitBestStreak(normal)).toBe(3);
    expect(habitCoverage(normal)).toBeCloseTo(6 / 7, 6);
    expect(habitWeekHits(normal, ref)).toBe(1); // Mon Mar 16 only in week Mar 16..22
    expect(formatFocusHours(habitTotalFocus(normal))).toBe('1h 30m');

    // Habit 2: counter habit (daily_target: 4, partial progress 2/4 today)
    const counter = byId.get(2)!;
    expect(counter.daily_target).toBe(4);
    expect(habitHit(counter, '2026-03-16')).toBe(false);
    expect(habitCountOn(counter, '2026-03-16')).toBe(2);
    expect(habitCountOn(counter, '2026-03-13')).toBe(5);
    expect(habitStreak(counter, ref)).toBe(4);
    expect(habitBestStreak(counter)).toBe(4);
    expect(habitCoverage(counter)).toBe(1);

    // Habit 3: weekday-scheduled [1, 3, 5] with skip on 2026-03-11
    const scheduled = byId.get(3)!;
    expect(scheduled.schedule_days).toEqual([1, 3, 5]);
    expect(scheduled.skips).toEqual(['2026-03-11']);
    expect(habitStreak(scheduled, ref)).toBe(6);
    expect(habitBestStreak(scheduled)).toBe(6);
    expect(formatFocusHours(habitTotalFocus(scheduled))).toBe('2h 20m');

    // Habit 4: archived habit with ended date
    const archived = byId.get(4)!;
    expect(archived.archived).toBe(true);
    expect(archived.ended).toBe('2026-02-28');
    expect(habitStreak(archived, ref)).toBe(0);
    expect(habitBestStreak(archived)).toBe(3);
    expect(habitCoverage(archived)).toBeCloseTo(5 / 7, 6);
    expect(formatFocusHours(habitTotalFocus(archived))).toBe('1h');
  });
});
