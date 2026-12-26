/**
 * Full-parity local storage, recurrence, habit, focus, undo/redo, import/export,
 * and Capacitor Android native integration engine for Mobile & Web builds.
 * 100% Schema-6 compatible with the desktop Rust `TheOther.exe` store.json.
 */
import { registerPlugin } from '@capacitor/core';
import type {
  FocusCompletedEvent,
  FocusSession,
  FocusSnapshot,
  FullStatePayload,
  Habit,
  HabitInput,
  ImportPreview,
  ImportSummary,
  LoadState,
  MutationResult,
  Prefs,
  Project,
  RepeatExtra,
  RepeatRule,
  StoreData,
  Task,
  TaskInput,
} from './types';
import {
  addDays,
  diffDays,
  habitBestStreak,
  habitIsScheduled,
  habitIsSkipped,
  habitStreak,
  isoWeekday,
  parseDateStr,
  parseHHMM,
  taskSpan,
  todayDate,
  toDateStr,
} from './date';

export const CURRENT_SCHEMA = 6;

const STORE_KEY = 'theother_v2_store_v1';
const STORE_BAK_KEY = 'theother_v2_store_bak';
const PRESET_CLEANUP_KEY = 'theother_v2_preset_cleanup_v1';
const NATIVE_STORE_FILE = 'store.json';
const NATIVE_STORE_BAK = 'store.bak';

const FOCUS_NOTIF_ID = 1001;
const DAILY_REMINDER_NOTIF_ID = 2001;
const TASK_REMINDER_ID_MIN = 30000;
const TASK_REMINDER_ID_MAX = 80000;

const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const ORDER_EPS = 1e-6;
const MAX_FOCUS_SESSIONS = 2000;

export function isCapacitorNative(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

// ───────────────────────────── UUID v4 Helper ─────────────────────────────

export function generateUid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ───────────────────────────── Native Focus Foreground Service Bridge ─────────────────────────────

interface FocusServicePayload {
  mode: string;
  totalSecs: number;
  elapsedSecs: number;
  targetTitle: string;
}

interface FocusLiveState {
  active?: boolean;
  phase?: 'idle' | 'running' | 'paused' | 'finished' | string;
  mode?: string;
  totalSecs?: number;
  elapsedSecs?: number;
  targetTitle?: string;
  pendingAction?: 'pause' | 'resume' | 'complete' | 'cancel' | 'finished' | null | string;
}

interface FocusNotificationNative {
  start(opts: FocusServicePayload): Promise<void>;
  pause(opts: FocusServicePayload): Promise<void>;
  resume(opts: FocusServicePayload): Promise<void>;
  updateTarget(opts: { targetTitle: string }): Promise<void>;
  stop(): Promise<void>;
  getLiveState(): Promise<FocusLiveState>;
  addListener(
    eventName: 'focusAction',
    listenerFunc: (data: {
      action: 'pause' | 'resume' | 'complete' | 'cancel' | 'finished' | string;
      elapsedSecs?: number;
    }) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

const FocusNotification = registerPlugin<FocusNotificationNative>('FocusNotification');

// ───────────────────────────── Native Android Helpers ─────────────────────────────

export async function triggerHaptic(kind: 'light' | 'medium' = 'light'): Promise<void> {
  if (!isCapacitorNative()) return;
  try {
    const { Haptics, ImpactStyle } = await import('@capacitor/haptics');
    await Haptics.impact({ style: kind === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light });
  } catch {
    // ignore on unsupported devices
  }
}

export async function syncMobileStatusBar(resolvedTheme: 'dark' | 'light'): Promise<void> {
  if (!isCapacitorNative()) return;
  try {
    const { StatusBar, Style } = await import('@capacitor/status-bar');
    await StatusBar.setOverlaysWebView({ overlay: false });
    if (resolvedTheme === 'light') {
      await StatusBar.setBackgroundColor({ color: '#fafafb' });
      await StatusBar.setStyle({ style: Style.Light });
    } else {
      await StatusBar.setBackgroundColor({ color: '#09090b' });
      await StatusBar.setStyle({ style: Style.Dark });
    }
  } catch {
    // ignore
  }
}

async function ensureNotifPermission(): Promise<boolean> {
  if (!isCapacitorNative()) return false;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    const perm = await LocalNotifications.checkPermissions();
    if (perm.display === 'granted') return true;
    const req = await LocalNotifications.requestPermissions();
    return req.display === 'granted';
  } catch {
    return false;
  }
}

export async function syncDailyReminderNotification(
  prefs: Prefs,
  data?: StoreData
): Promise<void> {
  if (!isCapacitorNative()) return;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    await LocalNotifications.cancel({ notifications: [{ id: DAILY_REMINDER_NOTIF_ID }] });
    if (!prefs.reminder_enabled) return;
    if (!(await ensureNotifPermission())) return;

    const d = data ?? storeData;
    const today = todayDate();
    const todayKey = toDateStr(today);
    const activeHabits = d ? d.habits.filter((h) => !h.archived) : [];
    const pendingToday = activeHabits.filter(
      (h) =>
        habitIsScheduled(h, today) &&
        !habitIsSkipped(h, todayKey) &&
        !h.marks.includes(todayKey)
    );

    const tonightAt = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
      prefs.reminder_hour,
      prefs.reminder_min,
      0,
      0
    );
    const shouldSkipTonight = d != null && pendingToday.length === 0 && tonightAt.getTime() > Date.now();

    if (shouldSkipTonight) {
      // All scheduled habits for today are already completed (or skipped):
      // schedule starting tomorrow at reminder_hour:reminder_min instead of firing tonight unnecessarily.
      const tomorrow = addDays(today, 1);
      const tomorrowAt = new Date(
        tomorrow.getFullYear(),
        tomorrow.getMonth(),
        tomorrow.getDate(),
        prefs.reminder_hour,
        prefs.reminder_min,
        0,
        0
      );
      await LocalNotifications.schedule({
        notifications: [
          {
            id: DAILY_REMINDER_NOTIF_ID,
            title: 'The Other · 每日习惯提醒',
            body: '今天还有习惯待打卡，花 1 分钟保持你的连续节律吧。',
            schedule: {
              at: tomorrowAt,
              allowWhileIdle: true,
            },
          },
        ],
      });
      return;
    }

    const body =
      pendingToday.length > 0
        ? `今天还有 ${pendingToday.length} 项习惯待打卡，花 1 分钟保持你的连续节律吧。`
        : '今天还有习惯待打卡，花 1 分钟保持你的连续节律吧。';

    await LocalNotifications.schedule({
      notifications: [
        {
          id: DAILY_REMINDER_NOTIF_ID,
          title: 'The Other · 每日习惯提醒',
          body,
          schedule: {
            on: {
              hour: prefs.reminder_hour,
              minute: prefs.reminder_min,
            },
            repeats: true,
            allowWhileIdle: true,
          },
        },
      ],
    });
  } catch {
    // ignore
  }
}

export async function syncTaskReminderNotifications(data: StoreData): Promise<void> {
  if (!isCapacitorNative()) return;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    const pending = await LocalNotifications.getPending();
    const toCancel = (pending.notifications ?? [])
      .filter((n) => n.id >= TASK_REMINDER_ID_MIN && n.id < TASK_REMINDER_ID_MAX)
      .map((n) => ({ id: n.id }));
    if (toCancel.length > 0) {
      await LocalNotifications.cancel({ notifications: toCancel });
    }

    if (!data.prefs.task_reminders_enabled) return;

    const today = todayDate();
    const maxDay = addDays(today, 7);
    const nowMs = Date.now();
    const notifications: Array<{
      id: number;
      title: string;
      body: string;
      schedule: { at: Date; allowWhileIdle: boolean };
    }> = [];
    const usedIds = new Set<number>();

    for (const t of data.tasks) {
      if (t.done) continue;
      const hm = parseHHMM(t.due_time);
      if (!hm) continue;
      const sp = taskSpan(t);
      if (!sp) continue;
      const dueDate = sp[1];
      if (diffDays(dueDate, today) < 0 || diffDays(dueDate, maxDay) > 0) continue;

      const fireAt = new Date(
        dueDate.getFullYear(),
        dueDate.getMonth(),
        dueDate.getDate(),
        hm[0],
        hm[1],
        0,
        0
      );
      if (fireAt.getTime() <= nowMs + 5000) continue;

      const notifId = TASK_REMINDER_ID_MIN + (Math.abs(t.id) % 49000);
      if (usedIds.has(notifId)) continue;
      usedIds.add(notifId);

      notifications.push({
        id: notifId,
        title: `任务提醒 (${t.due_time!.trim()})`,
        body: t.title,
        schedule: {
          at: fireAt,
          allowWhileIdle: true,
        },
      });
    }

    if (notifications.length === 0) return;
    if (!(await ensureNotifPermission())) return;
    await LocalNotifications.schedule({ notifications });
  } catch {
    // ignore
  }
}

async function scheduleFocusNotification(
  secsFromNow: number,
  title: string,
  isBreak: boolean
): Promise<void> {
  if (!isCapacitorNative() || secsFromNow <= 0) return;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    await LocalNotifications.cancel({ notifications: [{ id: FOCUS_NOTIF_ID }] });
    if (!(await ensureNotifPermission())) return;
    await LocalNotifications.schedule({
      notifications: [
        {
          id: FOCUS_NOTIF_ID,
          title: isBreak ? '短休结束' : '专注完成',
          body: isBreak ? '休息好了，准备开始下一轮专注吧。' : `已完成专注「${title}」`,
          schedule: {
            at: new Date(Date.now() + secsFromNow * 1000),
            allowWhileIdle: true,
          },
        },
      ],
    });
  } catch {
    // ignore
  }
}

async function cancelFocusNotification(): Promise<void> {
  if (!isCapacitorNative()) return;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    await LocalNotifications.cancel({ notifications: [{ id: FOCUS_NOTIF_ID }] });
  } catch {
    // ignore
  }
}

export async function sendTestMobileNotification(): Promise<void> {
  if (!isCapacitorNative()) {
    throw new Error('仅原生 App 支持系统通知测试');
  }
  const ok = await ensureNotifPermission();
  if (!ok) throw new Error('未授予系统通知权限，请在手机设置中开启');
  const { LocalNotifications } = await import('@capacitor/local-notifications');
  await LocalNotifications.schedule({
    notifications: [
      {
        id: 9999,
        title: 'The Other 通知测试',
        body: '手机端每日习惯提醒与锁屏专注通知已就绪。',
        schedule: { at: new Date(Date.now() + 800) },
      },
    ],
  });
}

// ───────────────────────────── Date & Recurrence Math (Parity with Rust) ─────────────────────────────

function daysInMonth(year: number, month1: number): number {
  return new Date(year, month1, 0).getDate();
}

function nextRepeatDate(
  d: Date,
  rule: RepeatRule | null | undefined,
  extra: RepeatExtra | null | undefined,
  anchorDay: number | null | undefined
): Date | null {
  if (extra) {
    if (extra.kind === 'yearly') {
      const ny = d.getFullYear() + 1;
      const nm = d.getMonth() + 1;
      const desired = Math.min(Math.max(anchorDay ?? d.getDate(), 1), 31);
      return new Date(ny, nm - 1, Math.min(desired, daysInMonth(ny, nm)));
    }
    if (extra.kind === 'every_n_days') {
      return addDays(d, Math.max(1, extra.days || 1));
    }
    if (extra.kind === 'custom_weekdays') {
      if (!extra.days?.length) return addDays(d, 1);
      let cur = addDays(d, 1);
      for (let i = 0; i < 8; i++) {
        if (extra.days.includes(isoWeekday(cur))) return cur;
        cur = addDays(cur, 1);
      }
      return addDays(d, 1);
    }
  }
  switch (rule) {
    case 'daily':
      return addDays(d, 1);
    case 'weekdays': {
      let cur = addDays(d, 1);
      while (isoWeekday(cur) >= 6) cur = addDays(cur, 1);
      return cur;
    }
    case 'weekly':
      return addDays(d, 7);
    case 'monthly': {
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      const ny = m === 12 ? y + 1 : y;
      const nm = m === 12 ? 1 : m + 1;
      const desired = Math.min(Math.max(anchorDay ?? d.getDate(), 1), 31);
      return new Date(ny, nm - 1, Math.min(desired, daysInMonth(ny, nm)));
    }
    default:
      return null;
  }
}

function spawnNextOccurrence(orig: Task, nextId: number, nextOrder: number): Task | null {
  if (!orig.repeat && !orig.repeat_extra) return null;
  const sp = taskSpan(orig);
  const baseStart = sp ? sp[0] : todayDate();
  const spanDays = sp ? Math.max(0, diffDays(sp[1], sp[0])) : 0;
  const anchor = orig.repeat_anchor_day ?? baseStart.getDate();
  const newStart = nextRepeatDate(baseStart, orig.repeat, orig.repeat_extra, anchor);
  if (!newStart) return null;
  const newEnd = addDays(newStart, spanDays);

  const now = Date.now();
  const next: Task = structuredClone(orig);
  next.id = nextId;
  next.uid = generateUid();
  next.done = false;
  next.created = now;
  next.updated = now;
  next.completed = null;
  next.order = nextOrder;
  next.focus_mins = 0;
  next.reminded_date = null;
  next.repeat_anchor_day = anchor;
  next.subtasks = orig.subtasks.map((s) => ({ ...s, done: false }));
  if (spanDays === 0) {
    delete next.fields.start;
    next.fields.due = toDateStr(newEnd);
  } else {
    next.fields.start = toDateStr(newStart);
    next.fields.due = toDateStr(newEnd);
  }
  return next;
}

// ───────────────────────────── Seed & Sanitize ─────────────────────────────

export function createSeedStore(): StoreData {
  return {
    schema: CURRENT_SCHEMA,
    theme: 'ink',
    next_id: 1,
    next_habit_id: 1,
    disabled: [],
    fields: [],
    projects: [],
    habits: [],
    tasks: [],
    focus_sessions: [],
    tombstones: {},
    archived_focus_mins: 0,
    prefs: {
      view: 'checkin',
      show_done: false,
      group_by_date: true,
      rail_labels: true,
      calendar_month: '',
      filter: 'open',
      flat: false,
      cal_week_view: false,
      cal_show_habits: true,
      reduce_motion: false,
      close_to_tray: true,
      reminder_enabled: true,
      reminder_hour: 21,
      reminder_min: 30,
      theme_mode: 'dark',
      launch_at_startup: false,
      hotkey: 'Alt+Shift+O',
      focus_default_mins: 25,
      focus_sound: true,
      task_reminders_enabled: true,
      sort_by: 'manual',
      sidebar_collapsed: false,
      window_maximized: false,
    },
  };
}

const LEGACY_PRESET_HABIT_NAMES = new Set([
  '深度阅读 30 分钟',
  '喝水 8 杯',
  '力量训练与拉伸',
  '早睡（23:30 前）',
]);

const LEGACY_PRESET_TASK_TITLES = new Set([
  '完成 The Other v2 架构评审与视觉验收',
  '精读《意识形态的崇高客体》第三章',
  '预约年度体检并同步日程',
  '整理下周工作复盘与 OKR 进度',
  '调研桌面端与手机端数据同步方案',
]);

const LEGACY_PRESET_SESSION_IDS = new Set(['fs-1', 'fs-2']);
const LEGACY_PRESET_PROJECT_IDS = new Set(['proj-work', 'proj-life', 'proj-read']);

/** One-time cleanup so over-installing removes v2.0.0 demo presets without touching user data. */
function cleanupLegacyPresetsOnce(d: StoreData): boolean {
  try {
    if (localStorage.getItem(PRESET_CLEANUP_KEY) === '1') return false;
  } catch {
    return false;
  }
  const origHabits = d.habits.length;
  const origTasks = d.tasks.length;
  const origSess = d.focus_sessions.length;

  d.habits = d.habits.filter((h) => !LEGACY_PRESET_HABIT_NAMES.has(h.name.trim()));
  d.tasks = d.tasks.filter((t) => !LEGACY_PRESET_TASK_TITLES.has(t.title.trim()));
  d.focus_sessions = d.focus_sessions.filter((s) => !LEGACY_PRESET_SESSION_IDS.has(s.id));

  // Remove preset projects only if no user tasks reference them
  const usedProjIds = new Set(d.tasks.map((t) => t.project_id).filter(Boolean));
  d.projects = d.projects.filter(
    (p) => !LEGACY_PRESET_PROJECT_IDS.has(p.id) || usedProjIds.has(p.id)
  );

  try {
    localStorage.setItem(PRESET_CLEANUP_KEY, '1');
  } catch {
    // ignore
  }
  return (
    d.habits.length !== origHabits ||
    d.tasks.length !== origTasks ||
    d.focus_sessions.length !== origSess
  );
}

function drainExcessFocusSessions(d: StoreData) {
  if (d.focus_sessions.length > MAX_FOCUS_SESSIONS) {
    const excess = d.focus_sessions.splice(0, d.focus_sessions.length - MAX_FOCUS_SESSIONS);
    const drainedMins = excess.reduce((sum, s) => sum + (s.duration_mins || 0), 0);
    d.archived_focus_mins = (d.archived_focus_mins ?? 0) + drainedMins;
  }
}

export function sanitizeStore(d: StoreData) {
  d.schema = CURRENT_SCHEMA;
  d.tasks = Array.isArray(d.tasks) ? d.tasks : [];
  d.habits = Array.isArray(d.habits) ? d.habits : [];
  d.projects = Array.isArray(d.projects) ? d.projects : [];
  d.focus_sessions = Array.isArray(d.focus_sessions) ? d.focus_sessions : [];
  d.fields = Array.isArray(d.fields) ? d.fields : [];
  d.disabled = Array.isArray(d.disabled) ? d.disabled : [];
  d.tombstones =
    d.tombstones && typeof d.tombstones === 'object' && !Array.isArray(d.tombstones)
      ? d.tombstones
      : {};
  d.archived_focus_mins =
    typeof d.archived_focus_mins === 'number' &&
    Number.isFinite(d.archived_focus_mins) &&
    d.archived_focus_mins >= 0
      ? Math.floor(d.archived_focus_mins)
      : 0;

  // GC tombstones older than 90 days
  const cutoff = Date.now() - TOMBSTONE_TTL_MS;
  for (const [uid, ts] of Object.entries(d.tombstones)) {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts < cutoff) {
      delete d.tombstones[uid];
    }
  }

  const defaultPrefs = createSeedStore().prefs;
  d.prefs = { ...defaultPrefs, ...(d.prefs ?? {}) };
  if (!d.prefs.theme_mode) {
    d.prefs.theme_mode = d.theme === 'paper' ? 'light' : 'dark';
  }
  if (!['checkin', 'records', 'list', 'board', 'calendar', 'settings'].includes(d.prefs.view)) {
    d.prefs.view = 'checkin';
  }
  if (d.prefs.reminder_hour < 0 || d.prefs.reminder_hour > 23) d.prefs.reminder_hour = 21;
  if (d.prefs.reminder_min < 0 || d.prefs.reminder_min > 59) d.prefs.reminder_min = 30;
  if (d.prefs.focus_default_mins <= 0 || d.prefs.focus_default_mins > 180) {
    d.prefs.focus_default_mins = 25;
  }

  const maxTid = d.tasks.reduce((m, t) => Math.max(m, t.id), 0);
  if (!d.next_id || d.next_id <= maxTid) d.next_id = maxTid + 1;
  const maxHid = d.habits.reduce((m, h) => Math.max(m, h.id), 0);
  if (!d.next_habit_id || d.next_habit_id <= maxHid) d.next_habit_id = maxHid + 1;

  for (let i = 0; i < d.projects.length; i++) {
    const p = d.projects[i];
    if (!p.order) p.order = i + 1;
    if (typeof p.updated !== 'number' || !Number.isFinite(p.updated)) {
      p.updated = 0;
    }
  }

  const projIds = new Set(d.projects.map((p) => p.id));

  for (let i = 0; i < d.habits.length; i++) {
    const h = d.habits[i];
    if (!h.uid || !h.uid.trim()) h.uid = generateUid();
    if (typeof h.updated !== 'number' || !Number.isFinite(h.updated)) {
      h.updated = typeof h.created === 'number' && Number.isFinite(h.created) ? h.created : 0;
    }
    if (!h.order) h.order = i + 1;
    h.marks = Array.from(new Set((h.marks ?? []).filter((m) => parseDateStr(m) !== null))).sort();
    h.skips = Array.from(new Set((h.skips ?? []).filter((m) => parseDateStr(m) !== null))).sort();
    h.counts = h.counts ?? {};
    h.notes = h.notes ?? {};
    h.focus_mins = h.focus_mins ?? {};
    h.schedule_days = Array.from(
      new Set((h.schedule_days ?? []).filter((x) => x >= 1 && x <= 7))
    ).sort((a, b) => a - b);
    h.daily_target = Math.max(1, Math.min(99, h.daily_target || 1));
    h.weekly = Math.max(0, Math.min(7, h.weekly || 0));
    if (h.archived && !parseDateStr(h.ended)) {
      h.ended = h.marks.at(-1) ?? toDateStr(todayDate());
    }
  }

  for (let i = 0; i < d.tasks.length; i++) {
    const t = d.tasks[i];
    if (!t.uid || !t.uid.trim()) t.uid = generateUid();
    if (typeof t.updated !== 'number' || !Number.isFinite(t.updated)) {
      t.updated = typeof t.created === 'number' && Number.isFinite(t.created) ? t.created : 0;
    }
    if (!t.order) t.order = i + 1;
    t.fields = t.fields ?? {};
    t.subtasks = Array.isArray(t.subtasks) ? t.subtasks : [];
    t.focus_mins = typeof t.focus_mins === 'number' && Number.isFinite(t.focus_mins) ? t.focus_mins : 0;

    // Normalize start/due span cleanly (matches Rust sanitize_data)
    const s = parseDateStr(typeof t.fields.start === 'string' ? t.fields.start : null);
    const due = parseDateStr(typeof t.fields.due === 'string' ? t.fields.due : null);
    if (s && due) {
      const [lo, hi] = s <= due ? [s, due] : [due, s];
      if (diffDays(lo, hi) === 0) {
        delete t.fields.start;
        t.fields.due = toDateStr(hi);
      } else {
        t.fields.start = toDateStr(lo);
        t.fields.due = toDateStr(hi);
      }
    } else if (s) {
      delete t.fields.start;
      t.fields.due = toDateStr(s);
    } else if (due) {
      delete t.fields.start;
      t.fields.due = toDateStr(due);
    } else {
      delete t.fields.start;
      delete t.fields.due;
    }

    if (t.due_time != null && !parseHHMM(t.due_time)) {
      t.due_time = null;
    }
    if (t.project_id && !projIds.has(t.project_id)) {
      t.project_id = null;
    }
  }

  drainExcessFocusSessions(d);
}

// ───────────────────────────── Engine State & Storage ─────────────────────────────

interface HistorySnapshot {
  tasks: Task[];
  habits: Habit[];
  projects: Project[];
  focus_sessions: FocusSession[];
  next_id: number;
  next_habit_id: number;
  tombstones: Record<string, number>;
  archived_focus_mins: number;
}

let storeData: StoreData | null = null;
let loadState: LoadState = { kind: 'loaded' };
let lastPersistError: string | null = null;
let readOnlyBlocked = false;
let hasNativeStoreFile = false;
let initPromise: Promise<void> | null = null;
let persistChain: Promise<void> = Promise.resolve();
let lastVisibleDateKey = toDateStr(todayDate());

const undoStack: Array<{ label: string; snap: string }> = [];
const redoStack: Array<{ label: string; snap: string }> = [];

// Wall-clock accurate focus engine (works accurately across mobile screen lock!)
interface FocusRuntime {
  phase: FocusSnapshot['phase'];
  mode: FocusSnapshot['mode'];
  totalSecs: number;
  accumulatedSecs: number;
  startedAtMs: number | null;
  sessionStartedMs: number;
  sessionFinalized: boolean;
  target: FocusSnapshot['target'];
  lastCompletedMins: number;
}

const focusRt: FocusRuntime = {
  phase: 'idle',
  mode: 'countdown',
  totalSecs: 1500,
  accumulatedSecs: 0,
  startedAtMs: null,
  sessionStartedMs: 0,
  sessionFinalized: true,
  target: { kind: 'free', id: null, title: '自由专注' },
  lastCompletedMins: 0,
};

let focusInterval: ReturnType<typeof setInterval> | null = null;
let focusBridgeInitialized = false;
let focusServiceActive = false;
let focusSyncSeq = 0;

const focusListeners = new Set<(s: FocusSnapshot) => void>();
const completedListeners = new Set<(e: FocusCompletedEvent) => void>();
const storeListeners = new Set<() => void>();
const persistErrorListeners = new Set<(err: string | null) => void>();

function setPersistError(err: string | null, emitStoreUpdate: boolean) {
  const changed = lastPersistError !== err;
  lastPersistError = err;
  if (changed || err !== null) {
    persistErrorListeners.forEach((cb) => cb(err));
    if (emitStoreUpdate) {
      storeListeners.forEach((cb) => cb());
    }
  }
}

async function readNativeFile(path: string): Promise<string | null> {
  try {
    const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
    const res = await Filesystem.readFile({
      path,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
    });
    return typeof res.data === 'string' ? res.data : null;
  } catch {
    return null;
  }
}

async function initNativeStorage(): Promise<void> {
  const rawMain = await readNativeFile(NATIVE_STORE_FILE);
  if (rawMain != null) {
    try {
      const parsed = JSON.parse(rawMain) as StoreData;
      if (typeof parsed.schema === 'number' && parsed.schema > CURRENT_SCHEMA) {
        storeData = parsed;
        hasNativeStoreFile = true;
        readOnlyBlocked = true;
        loadState = { kind: 'newer', found: parsed.schema, supported: CURRENT_SCHEMA };
        lastPersistError = `存档版本（Schema ${parsed.schema}）高于当前应用（Schema ${CURRENT_SCHEMA}），已进入只读保护模式`;
        return;
      }
      sanitizeStore(parsed);
      storeData = parsed;
      hasNativeStoreFile = true;
      readOnlyBlocked = false;
      loadState = { kind: 'loaded' };
      if (cleanupLegacyPresetsOnce(storeData)) {
        saveData();
      }
      return;
    } catch {
      // Fall through to store.bak recovery
    }
  }

  const rawBak = await readNativeFile(NATIVE_STORE_BAK);
  if (rawBak != null) {
    try {
      const parsed = JSON.parse(rawBak) as StoreData;
      if (!(typeof parsed.schema === 'number' && parsed.schema > CURRENT_SCHEMA)) {
        sanitizeStore(parsed);
        storeData = parsed;
        hasNativeStoreFile = true;
        readOnlyBlocked = false;
        loadState = {
          kind: 'restored',
          from_bak: NATIVE_STORE_BAK,
          backup: null,
          detail: rawMain != null ? '主存档损坏，已从 store.bak 恢复' : '主存档缺失，已从 store.bak 恢复',
        };
        saveData();
        return;
      }
    } catch {
      // Both main and bak failed to parse
    }
  }

  if (rawMain != null) {
    // Primary file existed but was corrupt and no valid bak recovered it
    storeData = createSeedStore();
    sanitizeStore(storeData);
    readOnlyBlocked = true;
    loadState = {
      kind: 'corrupt',
      backup: null,
      detail: '主存档解析失败，已初始化空白存档',
    };
    return;
  }

  // Neither store.json nor store.bak exists: migrate once from legacy localStorage if present
  try {
    const legacy = localStorage.getItem(STORE_KEY) ?? localStorage.getItem(STORE_BAK_KEY);
    if (legacy) {
      const migrated = JSON.parse(legacy) as StoreData;
      if (!(typeof migrated.schema === 'number' && migrated.schema > CURRENT_SCHEMA)) {
        sanitizeStore(migrated);
        cleanupLegacyPresetsOnce(migrated);
        storeData = migrated;
        readOnlyBlocked = false;
        loadState = { kind: 'loaded' };
        saveData();
        await persistChain;
        return;
      }
    }
  } catch {
    // Ignore corrupt legacy localStorage and fall back to fresh seed
  }

  storeData = createSeedStore();
  try {
    localStorage.setItem(PRESET_CLEANUP_KEY, '1');
  } catch {
    // ignore
  }
  sanitizeStore(storeData);
  readOnlyBlocked = false;
  loadState = { kind: 'fresh' };
  saveData();
  await persistChain;
}

function loadData(): StoreData {
  if (!storeData) {
    try {
      const saved = localStorage.getItem(STORE_KEY) ?? localStorage.getItem(STORE_BAK_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as StoreData;
        if (typeof parsed.schema === 'number' && parsed.schema > CURRENT_SCHEMA) {
          storeData = parsed;
          readOnlyBlocked = true;
          loadState = { kind: 'newer', found: parsed.schema, supported: CURRENT_SCHEMA };
          lastPersistError = `存档版本（Schema ${parsed.schema}）高于当前应用（Schema ${CURRENT_SCHEMA}），已进入只读保护模式`;
          return storeData;
        }
        storeData = parsed;
        sanitizeStore(storeData);
        loadState = { kind: 'loaded' };
        if (cleanupLegacyPresetsOnce(storeData)) {
          saveData();
        }
      } else {
        storeData = createSeedStore();
        try {
          localStorage.setItem(PRESET_CLEANUP_KEY, '1');
        } catch {
          // ignore
        }
        sanitizeStore(storeData);
        loadState = { kind: 'fresh' };
      }
    } catch {
      storeData = createSeedStore();
      sanitizeStore(storeData);
      loadState = { kind: 'corrupt', backup: null, detail: '读取本地数据失败，已初始化空白存档' };
    }
  }
  return storeData;
}

function saveData() {
  if (!storeData || readOnlyBlocked) return;
  storeData.schema = CURRENT_SCHEMA;
  const serialized = JSON.stringify(storeData);

  if (isCapacitorNative()) {
    persistChain = persistChain.then(async () => {
      try {
        const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
        if (hasNativeStoreFile) {
          try {
            await Filesystem.copy({
              from: NATIVE_STORE_FILE,
              to: NATIVE_STORE_BAK,
              directory: Directory.Data,
              toDirectory: Directory.Data,
            });
          } catch {
            try {
              await Filesystem.deleteFile({
                path: NATIVE_STORE_BAK,
                directory: Directory.Data,
              });
              await Filesystem.copy({
                from: NATIVE_STORE_FILE,
                to: NATIVE_STORE_BAK,
                directory: Directory.Data,
                toDirectory: Directory.Data,
              });
            } catch {
              // Proceed with primary write even if backup copy fails
            }
          }
        }
        await Filesystem.writeFile({
          path: NATIVE_STORE_FILE,
          data: serialized,
          directory: Directory.Data,
          encoding: Encoding.UTF8,
          recursive: true,
        });
        hasNativeStoreFile = true;
        if (lastPersistError !== null) {
          setPersistError(null, true);
        }
      } catch (e) {
        const msg = `保存本地存档失败：${e instanceof Error ? e.message : String(e)}`;
        setPersistError(msg, true);
      }
    });
    return;
  }

  // Non-native Web preview: localStorage with explicit QuotaExceededError tracking
  try {
    const prev = localStorage.getItem(STORE_KEY);
    if (prev) {
      try {
        localStorage.setItem(STORE_BAK_KEY, prev);
      } catch {
        // If backup fails due to tight quota, still try saving primary store
      }
    }
    localStorage.setItem(STORE_KEY, serialized);
    if (lastPersistError !== null) {
      setPersistError(null, false);
    }
  } catch (e) {
    const isQuota =
      (e instanceof DOMException && (e.name === 'QuotaExceededError' || e.code === 22)) ||
      (e instanceof Error && /quota/i.test(e.name + ' ' + e.message));
    const msg = isQuota
      ? '浏览器本地存储空间已满（QuotaExceededError），请先导出 JSON 备份并清理冗余数据'
      : `保存本地数据失败：${e instanceof Error ? e.message : String(e)}`;
    setPersistError(msg, false);
  }
}

// ───────────────────────────── Focus Timer & Native Bridge ─────────────────────────────

function focusElapsedSecs(): number {
  const live =
    focusRt.phase === 'running' && focusRt.startedAtMs != null
      ? Math.max(0, Math.floor((Date.now() - focusRt.startedAtMs) / 1000))
      : 0;
  return focusRt.accumulatedSecs + live;
}

function getFocusSnapshot(): FocusSnapshot {
  const elapsed = focusElapsedSecs();
  const remaining =
    focusRt.mode === 'stopwatch' ? 0 : Math.max(0, focusRt.totalSecs - elapsed);
  return {
    phase: focusRt.phase,
    mode: focusRt.mode,
    total_secs: focusRt.totalSecs,
    elapsed_secs: elapsed,
    remaining_secs: remaining,
    target: { ...focusRt.target },
    last_completed_mins: focusRt.lastCompletedMins,
  };
}

function emitFocusState() {
  const snap = getFocusSnapshot();
  focusListeners.forEach((cb) => cb(snap));
}

function finalizeFocusSession(elapsedSecs: number) {
  if (focusRt.sessionFinalized) return;
  focusRt.sessionFinalized = true;

  const mins = elapsedSecs >= 60 ? Math.max(1, Math.round(elapsedSecs / 60)) : 0;
  const d = loadData();
  let targetUid: string | null = null;
  let targetHabit: Habit | undefined;
  let targetTask: Task | undefined;

  if (focusRt.target.kind === 'habit' && focusRt.target.id != null) {
    targetHabit = d.habits.find((x) => x.id === focusRt.target.id);
    if (targetHabit?.uid) targetUid = targetHabit.uid;
  } else if (focusRt.target.kind === 'task' && focusRt.target.id != null) {
    targetTask = d.tasks.find((x) => x.id === focusRt.target.id);
    if (targetTask?.uid) targetUid = targetTask.uid;
  }

  const session: FocusSession = {
    id: generateUid(),
    started_at: focusRt.sessionStartedMs || Date.now() - elapsedSecs * 1000,
    ended_at: Date.now(),
    duration_mins: mins,
    mode: focusRt.mode,
    target_kind: focusRt.target.kind,
    target_id: focusRt.target.id,
    target_uid: targetUid,
    target_title: focusRt.target.title,
  };

  let autoChecked = false;
  if (focusRt.mode !== 'break' && mins >= 1) {
    const todayKey = toDateStr(todayDate());
    const now = Date.now();
    if (targetHabit) {
      targetHabit.focus_mins[todayKey] = (targetHabit.focus_mins[todayKey] ?? 0) + mins;
      if (!targetHabit.marks.includes(todayKey)) {
        stepHabitInternal(targetHabit, todayKey, 1);
        autoChecked = true;
      }
      targetHabit.updated = now;
    } else if (targetTask) {
      targetTask.focus_mins = (targetTask.focus_mins ?? 0) + mins;
      targetTask.updated = now;
    }
    d.focus_sessions.push(session);
    drainExcessFocusSessions(d);
    saveData();
    if (autoChecked) {
      syncDailyReminderNotification(d.prefs, d).catch(() => {});
    }
    storeListeners.forEach((cb) => cb());
  }

  const ev: FocusCompletedEvent = { session, auto_checked_habit: autoChecked };
  completedListeners.forEach((cb) => cb(ev));
}

function tickFocus() {
  if (focusRt.phase !== 'running') return;
  const elapsed = focusElapsedSecs();
  if (focusRt.mode !== 'stopwatch' && elapsed >= focusRt.totalSecs) {
    focusRt.accumulatedSecs = focusRt.totalSecs;
    focusRt.startedAtMs = null;
    focusRt.phase = 'finished';
    focusRt.lastCompletedMins = Math.round(focusRt.totalSecs / 60);
    if (focusInterval) {
      clearInterval(focusInterval);
      focusInterval = null;
    }
    if (isCapacitorNative() && focusServiceActive) {
      focusServiceActive = false;
      FocusNotification.stop().catch(() => {});
    }
    finalizeFocusSession(focusRt.totalSecs);
    emitFocusState();
    return;
  }
  emitFocusState();
}

function ensureFocusTicking() {
  if (focusInterval) {
    clearInterval(focusInterval);
    focusInterval = null;
  }
  if (focusRt.phase === 'running') {
    focusInterval = setInterval(tickFocus, 1000);
  }
}

/** Handles actions emitted from the native Android Foreground Service notification bar without looping back. */
function handleNativeFocusAction(action: string, elapsedSecs?: number) {
  const validElapsed =
    typeof elapsedSecs === 'number' && Number.isFinite(elapsedSecs)
      ? Math.max(0, Math.floor(elapsedSecs))
      : undefined;

  switch (action) {
    case 'pause': {
      if (focusRt.phase === 'running' || focusRt.phase === 'paused') {
        focusRt.accumulatedSecs = validElapsed ?? focusElapsedSecs();
        focusRt.startedAtMs = null;
        focusRt.phase = 'paused';
        ensureFocusTicking();
        emitFocusState();
      }
      break;
    }
    case 'resume': {
      if (focusRt.phase === 'paused' || focusRt.phase === 'running') {
        if (validElapsed !== undefined) focusRt.accumulatedSecs = validElapsed;
        focusRt.startedAtMs = Date.now();
        focusRt.phase = 'running';
        ensureFocusTicking();
        emitFocusState();
      }
      break;
    }
    case 'complete': {
      if (focusRt.phase === 'running' || focusRt.phase === 'paused') {
        const el = validElapsed ?? focusElapsedSecs();
        focusRt.accumulatedSecs = el;
        focusRt.startedAtMs = null;
        focusRt.phase = 'finished';
        focusRt.lastCompletedMins = el >= 60 ? Math.max(1, Math.round(el / 60)) : 0;
        focusServiceActive = false;
        ensureFocusTicking();
        cancelFocusNotification();
        finalizeFocusSession(el);
        emitFocusState();
      }
      break;
    }
    case 'cancel': {
      if (focusRt.phase !== 'idle') {
        focusRt.phase = 'idle';
        focusRt.accumulatedSecs = 0;
        focusRt.startedAtMs = null;
        focusRt.lastCompletedMins = 0;
        focusRt.sessionFinalized = true;
        focusServiceActive = false;
        ensureFocusTicking();
        cancelFocusNotification();
        emitFocusState();
      }
      break;
    }
    case 'finished': {
      if (focusRt.phase === 'running' || focusRt.phase === 'paused') {
        const el =
          focusRt.mode !== 'stopwatch'
            ? focusRt.totalSecs
            : (validElapsed ?? focusElapsedSecs());
        focusRt.accumulatedSecs = el;
        focusRt.startedAtMs = null;
        focusRt.phase = 'finished';
        focusRt.lastCompletedMins = el >= 60 ? Math.max(1, Math.round(el / 60)) : 0;
        focusServiceActive = false;
        ensureFocusTicking();
        cancelFocusNotification();
        finalizeFocusSession(el);
        emitFocusState();
      }
      break;
    }
  }
}

async function initFocusNotificationBridge(): Promise<void> {
  if (!isCapacitorNative() || focusBridgeInitialized) return;
  focusBridgeInitialized = true;
  try {
    await FocusNotification.addListener('focusAction', (ev) => {
      if (ev?.action) {
        handleNativeFocusAction(ev.action, ev.elapsedSecs);
      }
    });
  } catch {
    focusBridgeInitialized = false;
  }
}

async function reconcileFocusWithNativeService(): Promise<void> {
  if (!isCapacitorNative()) return;
  if (focusRt.phase !== 'running' && focusRt.phase !== 'paused' && !focusServiceActive) return;

  try {
    const live = await FocusNotification.getLiveState();
    if (!live) {
      if (focusRt.phase === 'running') tickFocus();
      return;
    }

    if (live.pendingAction) {
      handleNativeFocusAction(live.pendingAction, live.elapsedSecs);
      return;
    }

    if (live.phase === 'finished') {
      handleNativeFocusAction('finished', live.elapsedSecs);
      return;
    }

    if (live.phase === 'paused') {
      if (focusRt.phase !== 'paused') {
        handleNativeFocusAction('pause', live.elapsedSecs);
      } else if (typeof live.elapsedSecs === 'number' && Number.isFinite(live.elapsedSecs)) {
        focusRt.accumulatedSecs = Math.max(0, Math.floor(live.elapsedSecs));
        emitFocusState();
      }
      return;
    }

    if (live.phase === 'running') {
      if (focusRt.phase === 'paused') {
        handleNativeFocusAction('resume', live.elapsedSecs);
      } else if (focusRt.phase === 'running') {
        if (typeof live.elapsedSecs === 'number' && Number.isFinite(live.elapsedSecs)) {
          focusRt.accumulatedSecs = Math.max(0, Math.floor(live.elapsedSecs));
          focusRt.startedAtMs = Date.now();
        }
        tickFocus();
      }
      return;
    }

    if (
      (live.phase === 'idle' || live.active === false) &&
      (focusRt.phase === 'running' || focusRt.phase === 'paused')
    ) {
      // Countdown may have naturally finished while suspended before service exited
      if (focusRt.mode !== 'stopwatch' && focusElapsedSecs() >= focusRt.totalSecs) {
        handleNativeFocusAction('finished', focusRt.totalSecs);
      } else if (focusServiceActive) {
        handleNativeFocusAction('cancel');
      }
      return;
    }

    if (focusRt.phase === 'running') tickFocus();
  } catch {
    if (focusRt.phase === 'running') tickFocus();
  }
}

// Re-sync wall-clock timer & native Foreground Service state immediately when user resumes app
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const curDay = toDateStr(todayDate());
      if (curDay !== lastVisibleDateKey) {
        lastVisibleDateKey = curDay;
        if (storeData) {
          syncDailyReminderNotification(storeData.prefs, storeData).catch(() => {});
          syncTaskReminderNotifications(storeData).catch(() => {});
        }
      }
      if (isCapacitorNative()) {
        reconcileFocusWithNativeService().catch(() => {
          if (focusRt.phase === 'running') tickFocus();
        });
      } else if (focusRt.phase === 'running') {
        tickFocus();
      }
    }
  });
}

// ───────────────────────────── Habit & History Helpers ─────────────────────────────

function stepHabitInternal(h: Habit, dateKey: string, delta: number) {
  const target = Math.max(1, h.daily_target || 1);
  const cur = h.counts[dateKey] ?? (h.marks.includes(dateKey) ? target : 0);
  const next = Math.max(0, Math.min(999, cur + delta));
  if (next === 0) delete h.counts[dateKey];
  else h.counts[dateKey] = next;
  const has = h.marks.includes(dateKey);
  if (next >= target) {
    if (!has) {
      h.marks.push(dateKey);
      h.marks.sort();
    }
    h.skips = (h.skips ?? []).filter((x) => x !== dateKey);
  } else if (has) {
    h.marks = h.marks.filter((m) => m !== dateKey);
  }
}

function captureSnapshot(d: StoreData): string {
  const snap: HistorySnapshot = {
    tasks: d.tasks,
    habits: d.habits,
    projects: d.projects,
    focus_sessions: d.focus_sessions,
    next_id: d.next_id,
    next_habit_id: d.next_habit_id,
    tombstones: d.tombstones ?? {},
    archived_focus_mins: d.archived_focus_mins ?? 0,
  };
  return JSON.stringify(snap);
}

function applySnapshot(d: StoreData, snapJson: string) {
  const snap = JSON.parse(snapJson) as HistorySnapshot;
  d.tasks = snap.tasks;
  d.habits = snap.habits;
  d.projects = snap.projects;
  d.focus_sessions = snap.focus_sessions;
  d.next_id = snap.next_id;
  d.next_habit_id = snap.next_habit_id;
  d.tombstones = snap.tombstones ?? {};
  d.archived_focus_mins = snap.archived_focus_mins ?? 0;
}

function recordTombstone(d: StoreData, uid: string | null | undefined, ts = Date.now()) {
  if (!uid) return;
  d.tombstones = d.tombstones ?? {};
  d.tombstones[uid] = Math.max(d.tombstones[uid] ?? 0, ts);
}

function buildPayload(): FullStatePayload {
  const data = structuredClone(loadData());
  const nativePathDesc = 'App 私有数据目录 (store.json · 兼容桌面端 Schema 6)';
  return {
    data,
    load_state: structuredClone(loadState),
    last_error: lastPersistError,
    history: {
      can_undo: undoStack.length > 0,
      can_redo: redoStack.length > 0,
      undo_label: undoStack.at(-1)?.label ?? null,
      redo_label: redoStack.at(-1)?.label ?? null,
    },
    focus: getFocusSnapshot(),
    paths: {
      data_dir: isCapacitorNative() ? nativePathDesc : '浏览器本地存储',
      exports_dir: isCapacitorNative() ? '系统分享 / 文件下载' : '浏览器下载目录',
      store_file: isCapacitorNative() ? nativePathDesc : 'localStorage',
    },
    hotkey_active: false,
    autostart_enabled: false,
  };
}

function mutate(
  label: string,
  toast: string | null,
  fn: (d: StoreData) => void,
  opts?: { syncTasks?: boolean; syncHabits?: boolean }
): MutationResult {
  const d = loadData();
  if (readOnlyBlocked) {
    if (loadState.kind === 'newer') {
      throw new Error('当前存档版本较新，处于只读保护模式');
    }
    readOnlyBlocked = false;
  }
  const before = captureSnapshot(d);
  fn(d);
  undoStack.push({ label, snap: before });
  if (undoStack.length > 50) undoStack.shift();
  redoStack.length = 0;
  saveData();
  if (opts?.syncTasks) syncTaskReminderNotifications(d).catch(() => {});
  if (opts?.syncHabits) syncDailyReminderNotification(d.prefs, d).catch(() => {});
  return { state: buildPayload(), toast, undoable: true };
}

// ───────────────────────────── Markdown / CSV / JSON Export & Schema 6 Merge ─────────────────────────────

function escMd(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

export function renderMarkdownReport(data: StoreData, days: number): string {
  const end = todayDate();
  const start = addDays(end, -(Math.max(1, days) - 1));
  const startStr = toDateStr(start);
  const endStr = toDateStr(end);
  const projMap = new Map(data.projects.map((p) => [p.id, p.name]));

  let out =
    days <= 1
      ? `# The Other 日报 (${endStr})\n\n`
      : `# The Other 周期报告 (${startStr} ~ ${endStr})\n\n`;

  out += '## 习惯打卡\n\n';
  out += '| 习惯 | 区间打卡 | 当前连续 | 历史最长 | 专注分钟 | 状态 |\n';
  out += '| --- | ---: | ---: | ---: | ---: | --- |\n';
  for (const h of data.habits) {
    const rangeHits = h.marks.filter((m) => m >= startStr && m <= endStr).length;
    const rangeFocus = Object.entries(h.focus_mins ?? {})
      .filter(([k]) => k >= startStr && k <= endStr)
      .reduce((sum, [, v]) => sum + (v || 0), 0);
    out += `| ${escMd(h.name)} | ${rangeHits} 天 | ${habitStreak(h, end)} 天 | ${habitBestStreak(h)} 天 | ${rangeFocus} min | ${h.archived ? '已结束' : '进行中'} |\n`;
  }

  const openTasks = data.tasks.filter((t) => !t.done);
  const doneTasks = data.tasks.filter((t) => t.done);
  out += `\n## 待办任务（未完成 ${openTasks.length} / 已完成 ${doneTasks.length}）\n\n`;
  if (openTasks.length > 0) {
    out += '### 进行中\n';
    for (const t of openTasks) {
      const p = t.project_id && projMap.has(t.project_id) ? `[${projMap.get(t.project_id)}] ` : '';
      const sp = taskSpan(t);
      const due = sp
        ? diffDays(sp[0], sp[1]) === 0
          ? ` (${toDateStr(sp[1])})`
          : ` (${toDateStr(sp[0])} ~ ${toDateStr(sp[1])})`
        : '';
      const prio =
        typeof t.fields?.priority === 'string' && t.fields.priority
          ? ` [${t.fields.priority}]`
          : '';
      out += `- [ ] ${p}${escMd(t.title)}${prio}${due}\n`;
    }
    out += '\n';
  }
  if (doneTasks.length > 0) {
    out += '### 已完成\n';
    for (const t of doneTasks) {
      out += `- [x] ${escMd(t.title)}\n`;
    }
    out += '\n';
  }
  const totalFocus =
    (data.archived_focus_mins ?? 0) +
    data.focus_sessions.reduce((s, x) => s + (x.duration_mins || 0), 0);
  out += `## 专注统计\n\n- 累计专注记录：${data.focus_sessions.length} 次，共 ${totalFocus} 分钟\n`;
  return out;
}

function csvCell(s: string): string {
  return /[,"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function renderTasksCsv(data: StoreData): string {
  const projMap = new Map(data.projects.map((p) => [p.id, p.name]));
  let out = '\uFEFFID,标题,状态,清单,开始日期,截止日期,时间,优先级,标签,子任务,专注分钟,备注\n';
  for (const t of data.tasks) {
    const sp = taskSpan(t);
    const subs =
      t.subtasks && t.subtasks.length > 0
        ? `${t.subtasks.filter((s) => s.done).length}/${t.subtasks.length}`
        : '';
    const tags = Array.isArray(t.fields?.tags)
      ? t.fields.tags.join(';')
      : typeof t.fields?.tags === 'string'
        ? t.fields.tags
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .join(';')
        : '';
    const row = [
      String(t.id),
      t.title,
      t.done ? '已完成' : '未完成',
      (t.project_id && projMap.get(t.project_id)) || '收集箱',
      sp ? toDateStr(sp[0]) : '',
      sp ? toDateStr(sp[1]) : '',
      t.due_time ?? '',
      typeof t.fields?.priority === 'string' ? t.fields.priority : '',
      tags,
      subs,
      String(t.focus_mins ?? 0),
      t.notes ?? '',
    ];
    out += row.map(csvCell).join(',') + '\n';
  }
  return out;
}

function taskSignature(t: Task): string {
  return JSON.stringify({
    title: t.title.trim(),
    notes: (t.notes ?? '').trim(),
    done: t.done,
    fields: t.fields,
    subtasks: t.subtasks,
    repeat: t.repeat,
    repeat_extra: t.repeat_extra,
    due_time: t.due_time,
    project_id: t.project_id,
  });
}

/**
 * Schema 6 bidirectional-safe merge (exact parity with Rust `io_export.rs`).
 * Expects `incoming` already validated (`schema <= CURRENT_SCHEMA`).
 */
export function mergeStoreData(
  d: StoreData,
  incomingRaw: StoreData
): ImportSummary {
  const incoming = structuredClone(incomingRaw);
  const incomingTaskHadUid = (incoming.tasks ?? []).map((t) => Boolean(t.uid && t.uid.trim()));
  const incomingHabitHadUid = (incoming.habits ?? []).map((h) => Boolean(h.uid && h.uid.trim()));

  sanitizeStore(d);
  sanitizeStore(incoming);

  const summary: ImportSummary = {
    added_tasks: 0,
    added_habits: 0,
    merged_habits: 0,
    added_projects: 0,
    added_sessions: 0,
  };

  // 1. Merge tombstones (max timestamp per uid)
  d.tombstones = d.tombstones ?? {};
  for (const [uid, ts] of Object.entries(incoming.tombstones ?? {})) {
    if (typeof ts === 'number' && Number.isFinite(ts)) {
      d.tombstones[uid] = Math.max(d.tombstones[uid] ?? 0, ts);
    }
  }

  // 2. Prune local entities deleted by tombstones (deletedAt > entity.updated)
  d.tasks = d.tasks.filter((t) => {
    const delAt = t.uid ? d.tombstones?.[t.uid] : undefined;
    return !(delAt != null && delAt > (t.updated || 0));
  });
  d.habits = d.habits.filter((h) => {
    const delAt = h.uid ? d.tombstones?.[h.uid] : undefined;
    return !(delAt != null && delAt > (h.updated || 0));
  });
  const prunedProjIds = new Set<string>();
  d.projects = d.projects.filter((p) => {
    const delAt = d.tombstones?.[p.id];
    if (delAt != null && delAt > (p.updated || 0)) {
      prunedProjIds.add(p.id);
      return false;
    }
    return true;
  });
  if (prunedProjIds.size > 0) {
    for (const t of d.tasks) {
      if (t.project_id && prunedProjIds.has(t.project_id)) {
        t.project_id = null;
      }
    }
  }

  // 3. Merge custom field definitions
  const fieldKeys = new Set(d.fields.map((f) => f.key));
  for (const f of incoming.fields) {
    if (!fieldKeys.has(f.key)) {
      fieldKeys.add(f.key);
      d.fields.push(f);
    }
  }

  // 4. Merge projects (match by id, respect tombstones, LWW by updated)
  let nextPOrder = d.projects.reduce((m, p) => Math.max(m, p.order), 0);
  for (const p of incoming.projects) {
    const delAt = d.tombstones?.[p.id];
    if (delAt != null && delAt > (p.updated || 0)) continue;

    const existing = d.projects.find((x) => x.id === p.id);
    if (existing) {
      if ((p.updated || 0) > (existing.updated || 0)) {
        existing.name = p.name;
        existing.color = p.color;
        existing.order = p.order;
        existing.updated = p.updated;
      }
    } else {
      const cloned: Project = structuredClone(p);
      cloned.order = cloned.order || ++nextPOrder;
      d.projects.push(cloned);
      summary.added_projects++;
    }
  }

  // 5. Merge tasks (match by uid, fallback taskSignature for legacy v1/v5 imports;
  //    respect tombstones; LWW by updated preserving local numeric id)
  const taskUidMap = new Map<string, Task>();
  const taskSigMap = new Map<string, Task>();
  for (const t of d.tasks) {
    if (t.uid) taskUidMap.set(t.uid, t);
    taskSigMap.set(taskSignature(t), t);
  }
  let nextOrder = d.tasks.reduce((m, t) => Math.max(m, t.order), 0);
  for (let i = 0; i < incoming.tasks.length; i++) {
    const t = incoming.tasks[i];
    const hadUid = incomingTaskHadUid[i];
    const delAt = t.uid ? d.tombstones?.[t.uid] : undefined;
    if (delAt != null && delAt > (t.updated || 0)) continue;

    let existing: Task | undefined = t.uid ? taskUidMap.get(t.uid) : undefined;
    if (!existing && !hadUid) {
      existing = taskSigMap.get(taskSignature(t));
    }

    if (existing) {
      if ((t.updated || 0) > (existing.updated || 0)) {
        const keepId = existing.id;
        const keepUid = hadUid && t.uid ? t.uid : existing.uid;
        Object.assign(existing, structuredClone(t), {
          id: keepId,
          uid: keepUid,
        });
      }
    } else {
      const cloned = structuredClone(t);
      cloned.id = d.next_id++;
      cloned.order = ++nextOrder;
      if (!cloned.uid) cloned.uid = generateUid();
      d.tasks.push(cloned);
      taskUidMap.set(cloned.uid, cloned);
      taskSigMap.set(taskSignature(cloned), cloned);
      summary.added_tasks++;
    }
  }

  // 6. Merge habits (match by uid, fallback trimmed name for legacy imports;
  //    respect tombstones; union marks/skips, per-day max counts/focus_mins,
  //    merge notes, LWW metadata by updated)
  const habitUidMap = new Map<string, Habit>();
  const habitNameMap = new Map<string, Habit>();
  for (const h of d.habits) {
    if (h.uid) habitUidMap.set(h.uid, h);
    habitNameMap.set(h.name.trim(), h);
  }
  let nextHOrder = d.habits.reduce((m, h) => Math.max(m, h.order), 0);
  for (let i = 0; i < incoming.habits.length; i++) {
    const h = incoming.habits[i];
    const hadUid = incomingHabitHadUid[i];
    const delAt = h.uid ? d.tombstones?.[h.uid] : undefined;
    if (delAt != null && delAt > (h.updated || 0)) continue;

    let existing: Habit | undefined = h.uid ? habitUidMap.get(h.uid) : undefined;
    if (!existing && !hadUid) {
      existing = habitNameMap.get(h.name.trim());
    }

    if (existing) {
      existing.marks = Array.from(new Set([...existing.marks, ...h.marks])).sort();
      existing.skips = Array.from(
        new Set([...(existing.skips ?? []), ...(h.skips ?? [])])
      ).sort();
      for (const [k, v] of Object.entries(h.counts ?? {})) {
        existing.counts[k] = Math.max(existing.counts[k] ?? 0, v);
      }
      for (const [k, v] of Object.entries(h.focus_mins ?? {})) {
        existing.focus_mins[k] = Math.max(existing.focus_mins[k] ?? 0, v);
      }
      const incomingNewer = (h.updated || 0) > (existing.updated || 0);
      for (const [k, v] of Object.entries(h.notes ?? {})) {
        if (!existing.notes[k] || (incomingNewer && v)) {
          existing.notes[k] = v;
        }
      }
      if (incomingNewer) {
        existing.name = h.name;
        existing.archived = h.archived;
        existing.ended = h.ended;
        existing.order = h.order;
        existing.weekly = h.weekly;
        existing.daily_target = h.daily_target;
        existing.schedule_days = [...(h.schedule_days ?? [])];
        existing.updated = h.updated;
      }
      summary.merged_habits++;
    } else {
      const cloned = structuredClone(h);
      cloned.id = d.next_habit_id++;
      cloned.order = ++nextHOrder;
      if (!cloned.uid) cloned.uid = generateUid();
      d.habits.push(cloned);
      habitUidMap.set(cloned.uid, cloned);
      habitNameMap.set(cloned.name.trim(), cloned);
      summary.added_habits++;
    }
  }

  // 7. Merge focus sessions by id & archived_focus_mins = max(local, incoming)
  const sids = new Set(d.focus_sessions.map((s) => s.id));
  for (const s of incoming.focus_sessions) {
    if (!sids.has(s.id)) {
      sids.add(s.id);
      d.focus_sessions.push(structuredClone(s));
      summary.added_sessions++;
    }
  }
  d.archived_focus_mins = Math.max(
    d.archived_focus_mins ?? 0,
    incoming.archived_focus_mins ?? 0
  );

  sanitizeStore(d);
  return summary;
}

// Keep last selected browser/mobile file content for preview -> confirm import
let pendingImportRaw: { name: string; content: string } | null = null;

// ───────────────────────────── Exported Engine ─────────────────────────────

export const mobileEngine = {
  /** Idempotent async bootstrap: loads Android Filesystem store (or migrates localStorage), attaches Focus bridge & syncs reminders. */
  async init(): Promise<void> {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      if (isCapacitorNative()) {
        await initNativeStorage();
        await initFocusNotificationBridge();
      } else {
        loadData();
      }
      const d = loadData();
      syncDailyReminderNotification(d.prefs, d).catch(() => {});
      syncTaskReminderNotifications(d).catch(() => {});
    })();
    return initPromise;
  },

  flushPersist(): Promise<void> {
    return persistChain;
  },

  onPersistError(cb: (err: string | null) => void): () => void {
    persistErrorListeners.add(cb);
    return () => {
      persistErrorListeners.delete(cb);
    };
  },

  getState(): FullStatePayload {
    return buildPayload();
  },

  dismissLoadBanner(): FullStatePayload {
    if (loadState.kind !== 'newer') {
      loadState = { kind: 'loaded' };
    }
    return buildPayload();
  },

  createTask(input: TaskInput): MutationResult {
    const title = (input.title ?? '').trim();
    if (!title) throw new Error('任务标题不能为空');
    triggerHaptic('light');
    return mutate(
      `新建任务「${title}」`,
      null,
      (d) => {
        const id = d.next_id++;
        const now = Date.now();
        const fields: Record<string, unknown> = {};
        if (input.extra_fields) {
          for (const [k, v] of Object.entries(input.extra_fields)) {
            if (!['start', 'due', 'priority', 'tags'].includes(k) && v != null) {
              fields[k] = v;
            }
          }
        }
        const sDate = parseDateStr(input.start);
        const dDate = parseDateStr(input.due);
        if (sDate && dDate) {
          const [lo, hi] = sDate <= dDate ? [sDate, dDate] : [dDate, sDate];
          if (diffDays(lo, hi) === 0) {
            fields.due = toDateStr(hi);
          } else {
            fields.start = toDateStr(lo);
            fields.due = toDateStr(hi);
          }
        } else if (sDate) {
          fields.due = toDateStr(sDate);
        } else if (dDate) {
          fields.due = toDateStr(dDate);
        }
        if (input.priority && input.priority.trim()) fields.priority = input.priority.trim();
        const cleanTags = (input.tags ?? []).map((x) => x.trim()).filter(Boolean);
        if (cleanTags.length) fields.tags = cleanTags;

        const startDate = sDate && dDate ? (sDate <= dDate ? sDate : dDate) : (sDate ?? dDate);
        const validDueTime = input.due_time && parseHHMM(input.due_time) ? input.due_time.trim() : null;
        const t: Task = {
          id,
          uid: generateUid(),
          title,
          notes: input.notes ?? '',
          done: false,
          created: now,
          updated: now,
          completed: null,
          order: d.tasks.reduce((m, x) => Math.max(m, x.order), 0) + 1,
          fields,
          subtasks: (input.subtasks ?? []).filter((s) => s.text.trim()),
          repeat: input.repeat ?? null,
          repeat_extra: input.repeat_extra ?? null,
          repeat_anchor_day:
            (input.repeat || input.repeat_extra) && startDate ? startDate.getDate() : null,
          due_time: validDueTime,
          project_id: input.project_id || null,
          focus_mins: 0,
          reminded_date: null,
        };
        d.tasks.push(t);
      },
      { syncTasks: true }
    );
  },

  updateTask(id: number, input: TaskInput): MutationResult {
    const title = (input.title ?? '').trim();
    if (!title) throw new Error('任务标题不能为空');
    if (!loadData().tasks.some((x) => x.id === id)) throw new Error('任务不存在');
    return mutate(
      `编辑任务「${title}」`,
      null,
      (d) => {
        const t = d.tasks.find((x) => x.id === id);
        if (!t) return;
        t.title = title;
        t.notes = input.notes ?? '';
        t.updated = Date.now();
        t.project_id = input.project_id || null;
        t.due_time = input.due_time && parseHHMM(input.due_time) ? input.due_time.trim() : null;
        t.reminded_date = null;
        t.repeat = input.repeat ?? null;
        t.repeat_extra = input.repeat_extra ?? null;
        t.subtasks = (input.subtasks ?? []).filter((s) => s.text.trim());
        delete t.fields.start;
        delete t.fields.due;
        const sDate = parseDateStr(input.start);
        const dDate = parseDateStr(input.due);
        if (sDate && dDate) {
          const [lo, hi] = sDate <= dDate ? [sDate, dDate] : [dDate, sDate];
          if (diffDays(lo, hi) === 0) {
            t.fields.due = toDateStr(hi);
          } else {
            t.fields.start = toDateStr(lo);
            t.fields.due = toDateStr(hi);
          }
        } else if (sDate) {
          t.fields.due = toDateStr(sDate);
        } else if (dDate) {
          t.fields.due = toDateStr(dDate);
        }
        if (input.priority && input.priority.trim()) t.fields.priority = input.priority.trim();
        else delete t.fields.priority;
        const cleanTags = (input.tags ?? []).map((x) => x.trim()).filter(Boolean);
        if (cleanTags.length) t.fields.tags = cleanTags;
        else delete t.fields.tags;

        const startDate = sDate && dDate ? (sDate <= dDate ? sDate : dDate) : (sDate ?? dDate);
        if ((t.repeat || t.repeat_extra) && startDate) {
          t.repeat_anchor_day = startDate.getDate();
        } else if (!t.repeat && !t.repeat_extra) {
          t.repeat_anchor_day = null;
        }
        if (input.extra_fields) {
          for (const [k, v] of Object.entries(input.extra_fields)) {
            if (!['start', 'due', 'priority', 'tags'].includes(k)) {
              if (v == null) delete t.fields[k];
              else t.fields[k] = v;
            }
          }
        }
      },
      { syncTasks: true }
    );
  },

  toggleTask(id: number): MutationResult {
    const existing = loadData().tasks.find((t) => t.id === id);
    if (!existing) throw new Error('任务不存在');
    triggerHaptic('medium');
    const willRepeat = Boolean(!existing.done && (existing.repeat || existing.repeat_extra));
    const toast = existing.done
      ? `已重新打开「${existing.title}」`
      : willRepeat
        ? `已完成「${existing.title}」，已生成下一期`
        : `已完成「${existing.title}」`;
    return mutate(
      `切换任务「${existing.title}」`,
      toast,
      (d) => {
        const t = d.tasks.find((x) => x.id === id);
        if (!t) return;
        t.done = !t.done;
        t.updated = Date.now();
        t.completed = t.done ? t.updated : null;
        if (t.done && (t.repeat || t.repeat_extra)) {
          const nextOrder = d.tasks.reduce((m, x) => Math.max(m, x.order), 0) + 1;
          const spawned = spawnNextOccurrence(t, d.next_id++, nextOrder);
          if (spawned) d.tasks.push(spawned);
        }
      },
      { syncTasks: true }
    );
  },

  deleteTask(id: number): MutationResult {
    const existing = loadData().tasks.find((t) => t.id === id);
    if (!existing) throw new Error('任务不存在');
    return mutate(
      `删除任务「${existing.title}」`,
      `已删除「${existing.title}」`,
      (d) => {
        const target = d.tasks.find((t) => t.id === id);
        if (target?.uid) recordTombstone(d, target.uid);
        d.tasks = d.tasks.filter((t) => t.id !== id);
      },
      { syncTasks: true }
    );
  },

  reorderTask(id: number, targetOrder: number): MutationResult {
    return mutate('调整任务排序', null, (d) => {
      const t = d.tasks.find((x) => x.id === id);
      if (t) {
        t.order = targetOrder;
        t.updated = Date.now();
      }
      // Rebalance orders when any two adjacent orders are closer than ORDER_EPS (matches Rust)
      const orders = d.tasks.map((x) => x.order).sort((a, b) => a - b);
      let tight = false;
      for (let i = 1; i < orders.length; i++) {
        if (Math.abs(orders[i] - orders[i - 1]) < ORDER_EPS) {
          tight = true;
          break;
        }
      }
      if (tight) {
        d.tasks.sort((a, b) => a.order - b.order || a.id - b.id);
        d.tasks.forEach((x, idx) => {
          x.order = idx + 1;
        });
      }
    });
  },

  restageTask(id: number, stage: string): MutationResult {
    const t = todayDate();
    const map: Record<string, [string, Date | null]> = {
      today: ['移至今天', t],
      tomorrow: ['移至明天', addDays(t, 1)],
      later: ['移至之后', addDays(t, 3)],
      unscheduled: ['移至待安排', null],
    };
    const entry = map[stage];
    if (!entry) throw new Error('无效的目标阶段');
    if (!loadData().tasks.some((x) => x.id === id)) throw new Error('任务不存在');
    triggerHaptic('light');
    const [lbl, dest] = entry;
    return mutate(
      lbl,
      `已${lbl}`,
      (d) => {
        const item = d.tasks.find((x) => x.id === id);
        if (!item) return;
        const sp = taskSpan(item);
        const spanDays = sp ? Math.max(0, diffDays(sp[1], sp[0])) : 0;
        delete item.fields.start;
        delete item.fields.due;
        if (dest) {
          if (spanDays === 0) {
            item.fields.due = toDateStr(dest);
          } else {
            item.fields.start = toDateStr(dest);
            item.fields.due = toDateStr(addDays(dest, spanDays));
          }
          if (item.repeat || item.repeat_extra) {
            item.repeat_anchor_day = dest.getDate();
          }
        }
        item.reminded_date = null;
        item.updated = Date.now();
      },
      { syncTasks: true }
    );
  },

  rescheduleTask(id: number, dateStr: string | null): MutationResult {
    let dest: Date | null = null;
    if (dateStr && dateStr.trim()) {
      dest = parseDateStr(dateStr);
      if (!dest) throw new Error('无效日期格式');
    }
    if (!loadData().tasks.some((x) => x.id === id)) throw new Error('任务不存在');
    return mutate(
      '调整任务日期',
      null,
      (d) => {
        const item = d.tasks.find((x) => x.id === id);
        if (!item) return;
        const sp = taskSpan(item);
        const spanDays = sp ? Math.max(0, diffDays(sp[1], sp[0])) : 0;
        delete item.fields.start;
        delete item.fields.due;
        if (dest) {
          if (spanDays === 0) item.fields.due = toDateStr(dest);
          else {
            item.fields.start = toDateStr(dest);
            item.fields.due = toDateStr(addDays(dest, spanDays));
          }
          if (item.repeat || item.repeat_extra) {
            item.repeat_anchor_day = dest.getDate();
          }
        }
        item.reminded_date = null;
        item.updated = Date.now();
      },
      { syncTasks: true }
    );
  },

  clearCompletedTasks(): MutationResult {
    const count = loadData().tasks.filter((t) => t.done).length;
    if (count === 0) throw new Error('没有已完成的任务');
    return mutate(
      `清除 ${count} 条已完成任务`,
      `已清除 ${count} 条已完成任务`,
      (d) => {
        const now = Date.now();
        for (const t of d.tasks) {
          if (t.done && t.uid) recordTombstone(d, t.uid, now);
        }
        d.tasks = d.tasks.filter((t) => !t.done);
      },
      { syncTasks: true }
    );
  },

  createHabit(input: HabitInput): MutationResult {
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('习惯名称不能为空');
    triggerHaptic('light');
    return mutate(
      `新建习惯「${name}」`,
      null,
      (d) => {
        const now = Date.now();
        const h: Habit = {
          id: d.next_habit_id++,
          uid: generateUid(),
          name,
          marks: [],
          created: now,
          updated: now,
          archived: false,
          ended: null,
          order: d.habits.reduce((m, x) => Math.max(m, x.order), 0) + 1,
          weekly: Math.max(0, Math.min(7, input.weekly ?? 0)),
          daily_target: Math.max(1, Math.min(99, input.daily_target ?? 1)),
          counts: {},
          notes: {},
          focus_mins: {},
          schedule_days: Array.from(
            new Set((input.schedule_days ?? []).filter((x) => x >= 1 && x <= 7))
          ).sort((a, b) => a - b),
          skips: [],
        };
        d.habits.push(h);
      },
      { syncHabits: true }
    );
  },

  updateHabit(id: number, input: HabitInput): MutationResult {
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('习惯名称不能为空');
    if (!loadData().habits.some((x) => x.id === id)) throw new Error('习惯不存在');
    return mutate(
      `编辑习惯「${name}」`,
      null,
      (d) => {
        const h = d.habits.find((x) => x.id === id);
        if (!h) return;
        h.name = name;
        h.weekly = Math.max(0, Math.min(7, input.weekly ?? 0));
        h.schedule_days = Array.from(
          new Set((input.schedule_days ?? []).filter((x) => x >= 1 && x <= 7))
        ).sort((a, b) => a - b);
        const newTarget = Math.max(1, Math.min(99, input.daily_target ?? 1));
        if (h.daily_target !== newTarget) {
          const oldTarget = Math.max(1, h.daily_target || 1);
          for (const m of h.marks) {
            if (h.counts[m] == null) h.counts[m] = oldTarget;
          }
          h.daily_target = newTarget;
          const tStr = toDateStr(todayDate());
          const todayCount = h.counts[tStr] ?? 0;
          if (todayCount >= newTarget) {
            if (!h.marks.includes(tStr)) {
              h.marks.push(tStr);
              h.marks.sort();
            }
          } else {
            h.marks = h.marks.filter((m) => m !== tStr);
          }
        }
        h.updated = Date.now();
      },
      { syncHabits: true }
    );
  },

  toggleHabitDay(id: number, dateKey: string): MutationResult {
    if (!parseDateStr(dateKey)) throw new Error('无效日期');
    const existing = loadData().habits.find((h) => h.id === id);
    if (!existing) throw new Error('习惯不存在');
    triggerHaptic('medium');
    return mutate(
      `打卡「${existing.name}」`,
      null,
      (d) => {
        const h = d.habits.find((x) => x.id === id);
        if (!h) return;
        const idx = h.marks.indexOf(dateKey);
        if (idx >= 0) {
          h.marks.splice(idx, 1);
          delete h.counts[dateKey];
        } else {
          h.marks.push(dateKey);
          h.marks.sort();
          h.counts[dateKey] = Math.max(1, h.daily_target || 1);
          h.skips = (h.skips ?? []).filter((x) => x !== dateKey);
        }
        h.updated = Date.now();
      },
      { syncHabits: true }
    );
  },

  stepHabitCount(id: number, dateKey: string, delta: number): MutationResult {
    if (!parseDateStr(dateKey)) throw new Error('无效日期');
    if (!loadData().habits.some((h) => h.id === id)) throw new Error('习惯不存在');
    triggerHaptic('light');
    return mutate(
      '调整打卡次数',
      null,
      (d) => {
        const h = d.habits.find((x) => x.id === id);
        if (h) {
          stepHabitInternal(h, dateKey, delta);
          h.updated = Date.now();
        }
      },
      { syncHabits: true }
    );
  },

  setHabitNote(id: number, dateKey: string, note: string): MutationResult {
    if (!parseDateStr(dateKey)) throw new Error('无效日期');
    if (!loadData().habits.some((h) => h.id === id)) throw new Error('习惯不存在');
    return mutate('更新打卡备注', null, (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (!h) return;
      if (note.trim()) h.notes[dateKey] = note.trim();
      else delete h.notes[dateKey];
      h.updated = Date.now();
    });
  },

  toggleHabitSkip(id: number, dateKey: string): MutationResult {
    if (!parseDateStr(dateKey)) throw new Error('无效日期');
    if (!loadData().habits.some((h) => h.id === id)) throw new Error('习惯不存在');
    return mutate(
      '切换休息日',
      '已更新休息日标记',
      (d) => {
        const h = d.habits.find((x) => x.id === id);
        if (!h) return;
        h.skips = h.skips ?? [];
        if (h.skips.includes(dateKey)) h.skips = h.skips.filter((x) => x !== dateKey);
        else {
          h.skips.push(dateKey);
          h.skips.sort();
        }
        h.updated = Date.now();
      },
      { syncHabits: true }
    );
  },

  archiveHabit(id: number): MutationResult {
    const existing = loadData().habits.find((h) => h.id === id);
    if (!existing) throw new Error('习惯不存在');
    return mutate(
      `结束习惯「${existing.name}」`,
      `已结束「${existing.name}」，历史保留在记录页`,
      (d) => {
        const h = d.habits.find((x) => x.id === id);
        if (h) {
          h.archived = true;
          h.ended = toDateStr(todayDate());
          h.updated = Date.now();
        }
      },
      { syncHabits: true }
    );
  },

  resumeHabit(id: number): MutationResult {
    const existing = loadData().habits.find((h) => h.id === id);
    if (!existing) throw new Error('习惯不存在');
    return mutate(
      `恢复习惯「${existing.name}」`,
      `已恢复「${existing.name}」至今日打卡`,
      (d) => {
        const h = d.habits.find((x) => x.id === id);
        if (h) {
          h.archived = false;
          h.ended = null;
          h.updated = Date.now();
        }
      },
      { syncHabits: true }
    );
  },

  deleteHabit(id: number): MutationResult {
    const existing = loadData().habits.find((h) => h.id === id);
    if (!existing) throw new Error('习惯不存在');
    return mutate(
      `删除习惯「${existing.name}」`,
      `已删除习惯「${existing.name}」`,
      (d) => {
        const target = d.habits.find((h) => h.id === id);
        if (target?.uid) recordTombstone(d, target.uid);
        d.habits = d.habits.filter((h) => h.id !== id);
      },
      { syncHabits: true }
    );
  },

  reorderHabits(orderedIds: number[]): MutationResult {
    return mutate('调整习惯排序', null, (d) => {
      const now = Date.now();
      orderedIds.forEach((id, i) => {
        const h = d.habits.find((x) => x.id === id);
        if (h) {
          h.order = i + 1;
          h.updated = now;
        }
      });
    });
  },

  importTaskToHabit(taskId: number): MutationResult {
    const existing = loadData().tasks.find((t) => t.id === taskId);
    if (!existing) throw new Error('任务不存在');
    return mutate(
      `将任务「${existing.title}」转为习惯`,
      `已将「${existing.title}」移入习惯打卡`,
      (d) => {
        const t = d.tasks.find((x) => x.id === taskId);
        if (!t) return;
        const now = Date.now();
        if (t.uid) recordTombstone(d, t.uid, now);
        d.tasks = d.tasks.filter((x) => x.id !== taskId);
        d.habits.push({
          id: d.next_habit_id++,
          uid: generateUid(),
          name: t.title,
          marks: [],
          created: now,
          updated: now,
          archived: false,
          ended: null,
          order: d.habits.reduce((m, x) => Math.max(m, x.order), 0) + 1,
          weekly: 0,
          daily_target: 1,
          counts: {},
          notes: {},
          focus_mins: {},
          schedule_days: [],
          skips: [],
        });
      },
      { syncTasks: true, syncHabits: true }
    );
  },

  createProject(name: string, color: string): MutationResult {
    const clean = (name ?? '').trim();
    if (!clean) throw new Error('清单名称不能为空');
    return mutate(`新建清单「${clean}」`, null, (d) => {
      d.projects.push({
        id: `proj-${generateUid().slice(0, 8)}`,
        name: clean,
        color: color?.trim() || '#7C6FF7',
        order: d.projects.reduce((m, p) => Math.max(m, p.order), 0) + 1,
        updated: Date.now(),
      });
    });
  },

  updateProject(id: string, name: string, color: string): MutationResult {
    const clean = (name ?? '').trim();
    if (!clean) throw new Error('清单名称不能为空');
    if (!loadData().projects.some((x) => x.id === id)) throw new Error('清单不存在');
    return mutate(`重命名清单「${clean}」`, null, (d) => {
      const p = d.projects.find((x) => x.id === id);
      if (p) {
        p.name = clean;
        if (color?.trim()) p.color = color.trim();
        p.updated = Date.now();
      }
    });
  },

  deleteProject(id: string): MutationResult {
    return mutate('删除清单', '已删除清单，任务移回收集箱', (d) => {
      const now = Date.now();
      recordTombstone(d, id, now);
      d.projects = d.projects.filter((p) => p.id !== id);
      d.tasks.forEach((t) => {
        if (t.project_id === id) {
          t.project_id = null;
          t.updated = now;
        }
      });
    });
  },

  undo(): MutationResult {
    const entry = undoStack.pop();
    if (!entry) throw new Error('没有可撤销的操作');
    const d = loadData();
    redoStack.push({ label: entry.label, snap: captureSnapshot(d) });
    applySnapshot(d, entry.snap);
    saveData();
    syncDailyReminderNotification(d.prefs, d).catch(() => {});
    syncTaskReminderNotifications(d).catch(() => {});
    return { state: buildPayload(), toast: `已撤销：${entry.label}`, undoable: false };
  },

  redo(): MutationResult {
    const entry = redoStack.pop();
    if (!entry) throw new Error('没有可重做的操作');
    const d = loadData();
    undoStack.push({ label: entry.label, snap: captureSnapshot(d) });
    applySnapshot(d, entry.snap);
    saveData();
    syncDailyReminderNotification(d.prefs, d).catch(() => {});
    syncTaskReminderNotifications(d).catch(() => {});
    return { state: buildPayload(), toast: `已重做：${entry.label}`, undoable: false };
  },

  focusStart(
    mode: string,
    durationMins: number,
    targetKind: string,
    targetId: number | null,
    targetTitle: string
  ): FocusSnapshot {
    const secs = Math.max(1, Math.min(240, durationMins)) * 60;
    focusRt.mode = (mode === 'stopwatch' || mode === 'break'
      ? mode
      : 'countdown') as FocusSnapshot['mode'];
    focusRt.totalSecs = secs;
    focusRt.accumulatedSecs = 0;
    focusRt.startedAtMs = Date.now();
    focusRt.sessionStartedMs = Date.now();
    focusRt.sessionFinalized = false;
    focusRt.target = { kind: targetKind, id: targetId, title: targetTitle || '自由专注' };
    focusRt.phase = 'running';
    focusRt.lastCompletedMins = 0;
    const seq = ++focusSyncSeq;
    ensureFocusTicking();

    if (isCapacitorNative()) {
      ensureNotifPermission()
        .then(() => {
          if (seq !== focusSyncSeq || focusRt.phase !== 'running') return;
          return FocusNotification.start({
            mode: focusRt.mode,
            totalSecs: focusRt.totalSecs,
            elapsedSecs: focusElapsedSecs(),
            targetTitle: focusRt.target.title,
          });
        })
        .then(() => {
          if (seq !== focusSyncSeq || focusRt.phase !== 'running') return;
          focusServiceActive = true;
          cancelFocusNotification();
        })
        .catch(() => {
          if (seq !== focusSyncSeq || focusRt.phase !== 'running') return;
          focusServiceActive = false;
          if (focusRt.mode !== 'stopwatch') {
            scheduleFocusNotification(secs, focusRt.target.title, focusRt.mode === 'break');
          }
        });
    }

    emitFocusState();
    return getFocusSnapshot();
  },

  focusPause(): FocusSnapshot {
    if (focusRt.phase === 'running') {
      focusSyncSeq++;
      focusRt.accumulatedSecs = focusElapsedSecs();
      focusRt.startedAtMs = null;
      focusRt.phase = 'paused';
      ensureFocusTicking();
      cancelFocusNotification();
      if (isCapacitorNative()) {
        FocusNotification.pause({
          mode: focusRt.mode,
          totalSecs: focusRt.totalSecs,
          elapsedSecs: focusRt.accumulatedSecs,
          targetTitle: focusRt.target.title,
        }).catch(() => {
          focusServiceActive = false;
        });
      }
      emitFocusState();
    }
    return getFocusSnapshot();
  },

  focusResume(): FocusSnapshot {
    if (focusRt.phase === 'paused') {
      const seq = ++focusSyncSeq;
      focusRt.startedAtMs = Date.now();
      focusRt.phase = 'running';
      ensureFocusTicking();
      if (isCapacitorNative()) {
        FocusNotification.resume({
          mode: focusRt.mode,
          totalSecs: focusRt.totalSecs,
          elapsedSecs: focusRt.accumulatedSecs,
          targetTitle: focusRt.target.title,
        })
          .then(() => {
            if (seq !== focusSyncSeq || focusRt.phase !== 'running') return;
            focusServiceActive = true;
            cancelFocusNotification();
          })
          .catch(() => {
            if (seq !== focusSyncSeq || focusRt.phase !== 'running') return;
            focusServiceActive = false;
            if (focusRt.mode !== 'stopwatch') {
              const rem = Math.max(1, focusRt.totalSecs - focusRt.accumulatedSecs);
              scheduleFocusNotification(rem, focusRt.target.title, focusRt.mode === 'break');
            }
          });
      }
      emitFocusState();
    }
    return getFocusSnapshot();
  },

  focusCancel(): FocusSnapshot {
    focusSyncSeq++;
    focusRt.phase = 'idle';
    focusRt.accumulatedSecs = 0;
    focusRt.startedAtMs = null;
    focusRt.lastCompletedMins = 0;
    focusRt.sessionFinalized = true;
    focusServiceActive = false;
    ensureFocusTicking();
    cancelFocusNotification();
    if (isCapacitorNative()) {
      FocusNotification.stop().catch(() => {});
    }
    emitFocusState();
    return getFocusSnapshot();
  },

  focusDismissFinished(): FocusSnapshot {
    if (focusRt.phase === 'finished') {
      focusRt.phase = 'idle';
      focusRt.accumulatedSecs = 0;
      focusRt.startedAtMs = null;
      emitFocusState();
    }
    return getFocusSnapshot();
  },

  focusCompleteEarly(): FullStatePayload {
    if (focusRt.phase === 'running' || focusRt.phase === 'paused') {
      focusSyncSeq++;
      const el = focusElapsedSecs();
      focusRt.accumulatedSecs = el;
      focusRt.startedAtMs = null;
      focusRt.phase = 'finished';
      focusRt.lastCompletedMins = el >= 60 ? Math.max(1, Math.round(el / 60)) : 0;
      focusServiceActive = false;
      ensureFocusTicking();
      cancelFocusNotification();
      if (isCapacitorNative()) {
        FocusNotification.stop().catch(() => {});
      }
      finalizeFocusSession(el);
      emitFocusState();
    }
    return buildPayload();
  },

  focusSetTarget(targetKind: string, targetId: number | null, targetTitle: string): FocusSnapshot {
    focusRt.target = { kind: targetKind, id: targetId, title: targetTitle || '自由专注' };
    if (isCapacitorNative() && (focusRt.phase === 'running' || focusRt.phase === 'paused')) {
      FocusNotification.updateTarget({ targetTitle: focusRt.target.title }).catch(() => {});
    }
    emitFocusState();
    return getFocusSnapshot();
  },

  updatePrefs(patch: Partial<Prefs>): FullStatePayload {
    const d = loadData();
    const cleanPatch: Partial<Prefs> = { ...patch };
    if (typeof cleanPatch.reminder_hour === 'number') {
      cleanPatch.reminder_hour = Math.max(0, Math.min(23, Math.floor(cleanPatch.reminder_hour)));
    }
    if (typeof cleanPatch.reminder_min === 'number') {
      cleanPatch.reminder_min = Math.max(0, Math.min(59, Math.floor(cleanPatch.reminder_min)));
    }
    if (typeof cleanPatch.focus_default_mins === 'number') {
      cleanPatch.focus_default_mins = Math.max(
        1,
        Math.min(180, Math.floor(cleanPatch.focus_default_mins))
      );
    }
    Object.assign(d.prefs, cleanPatch);
    if (cleanPatch.theme_mode) {
      d.theme = cleanPatch.theme_mode === 'light' ? 'paper' : 'ink';
    }
    saveData();
    if (
      cleanPatch.reminder_enabled !== undefined ||
      cleanPatch.reminder_hour !== undefined ||
      cleanPatch.reminder_min !== undefined
    ) {
      syncDailyReminderNotification(d.prefs, d).catch(() => {});
    }
    if (cleanPatch.task_reminders_enabled !== undefined) {
      syncTaskReminderNotifications(d).catch(() => {});
    }
    return buildPayload();
  },

  async pickAndPreviewJsonFile(): Promise<ImportPreview | null> {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return resolve(null);
        try {
          const text = await file.text();
          const parsed = JSON.parse(text) as StoreData;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('JSON 内容不是有效的存档对象');
          }
          pendingImportRaw = { name: file.name, content: text };
          resolve({
            path: file.name,
            task_count: parsed.tasks?.length ?? 0,
            habit_count: parsed.habits?.length ?? 0,
            project_count: parsed.projects?.length ?? 0,
            focus_count: parsed.focus_sessions?.length ?? 0,
            schema: parsed.schema ?? 5,
          });
        } catch (e) {
          reject(new Error(`JSON 格式无效：${e instanceof Error ? e.message : String(e)}`));
        }
      };
      input.click();
    });
  },

  importJsonText(rawJson: string, mode: 'merge' | 'replace'): [MutationResult, ImportSummary] {
    let incoming: StoreData;
    try {
      incoming = JSON.parse(rawJson) as StoreData;
    } catch (e) {
      throw new Error(`JSON 格式无效：${e instanceof Error ? e.message : String(e)}`);
    }
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      throw new Error('JSON 备份格式无效');
    }
    // Reject high-schema backups BEFORE sanitizing so schema number is not overwritten
    if (typeof incoming.schema === 'number' && incoming.schema > CURRENT_SCHEMA) {
      throw new Error(
        `备份文件版本（Schema ${incoming.schema}）高于当前应用支持的版本（Schema ${CURRENT_SCHEMA}），请先升级应用后再导入`
      );
    }

    let summary: ImportSummary = {
      added_tasks: 0,
      added_habits: 0,
      merged_habits: 0,
      added_projects: 0,
      added_sessions: 0,
    };

    const res = mutate(
      mode === 'replace' ? '覆盖导入 JSON 数据' : '合并导入 JSON 数据',
      null,
      (d) => {
        if (mode === 'replace') {
          const cleanIncoming = structuredClone(incoming);
          sanitizeStore(cleanIncoming);
          summary = {
            added_tasks: cleanIncoming.tasks.length,
            added_habits: cleanIncoming.habits.length,
            merged_habits: 0,
            added_projects: cleanIncoming.projects.length,
            added_sessions: cleanIncoming.focus_sessions.length,
          };
          const keepPrefs = d.prefs;
          Object.assign(d, cleanIncoming, { prefs: keepPrefs });
          sanitizeStore(d);
          return;
        }
        summary = mergeStoreData(d, incoming);
      },
      { syncTasks: true, syncHabits: true }
    );
    res.toast = `导入完成：新增 ${summary.added_tasks} 条任务、${summary.added_habits} 个习惯（合并 ${summary.merged_habits} 个）`;
    return [res, summary];
  },

  importPendingJson(mode: 'merge' | 'replace'): [MutationResult, ImportSummary] {
    if (!pendingImportRaw) throw new Error('请先选择 JSON 备份文件');
    const result = this.importJsonText(pendingImportRaw.content, mode);
    pendingImportRaw = null;
    return result;
  },

  async exportData(kind: 'json' | 'md_daily' | 'md_weekly' | 'csv'): Promise<string> {
    const d = loadData();
    const stamp = toDateStr(todayDate());
    const map: Record<typeof kind, [string, string, string]> = {
      json: [`theother-backup-${stamp}.json`, 'application/json', JSON.stringify(d, null, 2)],
      md_daily: [`theother-daily-${stamp}.md`, 'text/markdown', renderMarkdownReport(d, 1)],
      md_weekly: [`theother-weekly-${stamp}.md`, 'text/markdown', renderMarkdownReport(d, 7)],
      csv: [`theother-tasks-${stamp}.csv`, 'text/csv;charset=utf-8', renderTasksCsv(d)],
    };
    const [filename, mime, content] = map[kind];

    if (isCapacitorNative()) {
      const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
      const { Share } = await import('@capacitor/share');
      const written = await Filesystem.writeFile({
        path: filename,
        data: content,
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
      });
      await Share.share({
        title: filename,
        url: written.uri,
        dialogTitle: '保存或分享 The Other 数据',
      });
      return filename;
    }

    // Standard browser download fallback
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return filename;
  },

  subscribe(handlers: {
    onFocusState: (s: FocusSnapshot) => void;
    onFocusCompleted: (e: FocusCompletedEvent) => void;
    onStoreUpdated: () => void;
  }): () => void {
    focusListeners.add(handlers.onFocusState);
    completedListeners.add(handlers.onFocusCompleted);
    storeListeners.add(handlers.onStoreUpdated);
    return () => {
      focusListeners.delete(handlers.onFocusState);
      completedListeners.delete(handlers.onFocusCompleted);
      storeListeners.delete(handlers.onStoreUpdated);
    };
  },
};
