import type { Habit, RepeatExtra, RepeatRule, Task } from './types';

export const WEEKDAY_CN = ['一', '二', '三', '四', '五', '六', '日'];
export const WEEKDAY_FULL = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function todayDate(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

export function todayStr(): string {
  return toDateStr(todayDate());
}

export function parseDateStr(s: string | null | undefined): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const day = Number(m[3]);
  const d = new Date(y, mo, day);
  if (d.getFullYear() !== y || d.getMonth() !== mo || d.getDate() !== day) return null;
  return d;
}

export function parseHHMM(s: string | null | undefined): [number, number] | null {
  if (!s) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh >= 0 && hh < 24 && mm >= 0 && mm < 60) return [hh, mm];
  return null;
}

export function formatDateTimeShort(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function addDays(d: Date, delta: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + delta);
}

export function diffDays(a: Date, b: Date): number {
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcA - utcB) / 86400000);
}

/** Monday = 1 .. Sunday = 7 */
export function isoWeekday(d: Date): number {
  const w = d.getDay();
  return w === 0 ? 7 : w;
}

export function weekOf(d: Date): Date[] {
  const wd = isoWeekday(d);
  const mon = addDays(d, -(wd - 1));
  return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
}

export function lastNDays(end: Date, n: number): Date[] {
  return Array.from({ length: n }, (_, i) => addDays(end, -(n - 1 - i)));
}

export function shortDate(d: Date): string {
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatMonthDayCN(d: Date): string {
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function humanDate(dateStr: string | null | undefined): string {
  const d = parseDateStr(dateStr);
  if (!d) return '';
  const diff = diffDays(d, todayDate());
  if (diff < 0) return `逾期 ${-diff} 天`;
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  if (diff <= 6) return `${diff} 天后 · ${WEEKDAY_FULL[isoWeekday(d) - 1]}`;
  if (d.getFullYear() === todayDate().getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export function taskSpan(t: Task): [Date, Date] | null {
  const s = parseDateStr(typeof t.fields?.start === 'string' ? t.fields.start : null);
  const d = parseDateStr(typeof t.fields?.due === 'string' ? t.fields.due : null);
  if (s && d) return s <= d ? [s, d] : [d, s];
  if (s) return [s, s];
  if (d) return [d, d];
  return null;
}

export function taskSpanStr(t: Task): [string, string] | null {
  const sp = taskSpan(t);
  return sp ? [toDateStr(sp[0]), toDateStr(sp[1])] : null;
}

export function humanTaskSpan(t: Task): string {
  const sp = taskSpan(t);
  if (!sp) return '';
  const [s, e] = sp;
  const base =
    diffDays(s, e) === 0 ? humanDate(toDateStr(e)) : `${shortDate(s)} – ${shortDate(e)}`;
  return t.due_time ? `${base} ${t.due_time}` : base;
}

export function taskPriority(t: Task): '' | '低' | '中' | '高' {
  const p = t.fields?.priority;
  if (p === '高' || p === '中' || p === '低') return p;
  return '';
}

export function taskTags(t: Task): string[] {
  const raw = t.fields?.tags;
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === 'string' && x.length > 0);
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

export type TaskStage = 'overdue' | 'today' | 'later' | 'unscheduled';

export function taskStage(t: Task, ref = todayDate()): TaskStage {
  const sp = taskSpan(t);
  if (!sp) return 'unscheduled';
  const [s, e] = sp;
  const refDiffEnd = diffDays(e, ref);
  const refDiffStart = diffDays(s, ref);
  if (refDiffEnd < 0) return 'overdue';
  if (refDiffStart <= 0 && refDiffEnd >= 0) return 'today';
  return 'later';
}

export function repeatLabel(r: RepeatRule | null | undefined, extra: RepeatExtra | null | undefined): string {
  if (extra) {
    if (extra.kind === 'yearly') return '每年';
    if (extra.kind === 'every_n_days') return `每 ${extra.days} 天`;
    if (extra.kind === 'custom_weekdays') {
      return '每' + extra.days.map((d) => WEEKDAY_CN[d - 1] ?? '').join('、');
    }
  }
  switch (r) {
    case 'daily': return '每天';
    case 'weekdays': return '工作日';
    case 'weekly': return '每周';
    case 'monthly': return '每月';
    default: return '';
  }
}

// ── Habit analytics (matches Rust backend logic identically) ──

export function habitIsScheduled(h: Habit, d: Date): boolean {
  if (!h.schedule_days || h.schedule_days.length === 0) return true;
  return h.schedule_days.includes(isoWeekday(d));
}

export function habitIsSkipped(h: Habit, dateKey: string): boolean {
  return Boolean(h.skips && h.skips.includes(dateKey));
}

export function habitHit(h: Habit, dateKey: string): boolean {
  return h.marks.includes(dateKey);
}

export function habitCountOn(h: Habit, dateKey: string): number {
  if (h.counts && typeof h.counts[dateKey] === 'number') return h.counts[dateKey];
  return habitHit(h, dateKey) ? Math.max(1, h.daily_target || 1) : 0;
}

export function habitStreak(h: Habit, ref = todayDate()): number {
  const refStr = toDateStr(ref);
  let cur = habitHit(h, refStr) ? ref : addDays(ref, -1);
  let n = 0;
  let restGuard = 0;
  while (n < 3650) {
    const key = toDateStr(cur);
    if (habitHit(h, key)) {
      n++;
      restGuard = 0;
    } else if (!habitIsScheduled(h, cur) || habitIsSkipped(h, key)) {
      restGuard++;
      if (restGuard > 366) break;
    } else {
      break;
    }
    cur = addDays(cur, -1);
  }
  return n;
}

export function habitBestStreak(h: Habit): number {
  const dates = h.marks.map(parseDateStr).filter((d): d is Date => d !== null);
  if (dates.length === 0) return 0;
  dates.sort((a, b) => a.getTime() - b.getTime());
  const markSet = new Set(h.marks);
  let best = 0;
  let run = 0;
  let cur = dates[0];
  const end = dates[dates.length - 1];
  while (cur <= end) {
    const key = toDateStr(cur);
    if (markSet.has(key)) {
      run++;
      if (run > best) best = run;
    } else if (habitIsScheduled(h, cur) && !habitIsSkipped(h, key)) {
      run = 0;
    }
    cur = addDays(cur, 1);
  }
  return best;
}

export function habitWeekHits(h: Habit, ref = todayDate()): number {
  return weekOf(ref).filter((d) => habitHit(h, toDateStr(d))).length;
}

export function habitCoverage(h: Habit): number {
  if (h.marks.length === 0) return 0;
  const sorted = [...h.marks].sort();
  const first = parseDateStr(sorted[0]);
  const last = parseDateStr(sorted[sorted.length - 1]);
  if (!first || !last) return 0;
  const span = diffDays(last, first) + 1;
  return span > 0 ? Math.min(1, h.marks.length / span) : 0;
}

export function habitTotalFocus(h: Habit): number {
  return Object.values(h.focus_mins || {}).reduce((acc, v) => acc + (v || 0), 0);
}

export function formatDurationSecs(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${pad2(m)}:${pad2(rem)}`;
  return `${pad2(m)}:${pad2(rem)}`;
}

export function formatFocusHours(mins: number): string {
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}
