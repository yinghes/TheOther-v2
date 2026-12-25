/**
 * Full-parity local storage, recurrence, habit, focus, undo/redo, import/export,
 * and Capacitor Android native integration engine for Mobile & Web builds.
 * 100% Schema-5 compatible with the desktop Rust `TheOther.exe` store.json.
 */
import type {
  FocusCompletedEvent,
  FocusSession,
  FocusSnapshot,
  FullStatePayload,
  Habit,
  HabitInput,
  ImportPreview,
  ImportSummary,
  MutationResult,
  Prefs,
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
  habitStreak,
  isoWeekday,
  parseDateStr,
  taskSpan,
  todayDate,
  toDateStr,
} from './date';

const STORE_KEY = 'theother_v2_store_v1';
const STORE_BAK_KEY = 'theother_v2_store_bak';
const FOCUS_NOTIF_ID = 1001;
const DAILY_REMINDER_NOTIF_ID = 2001;

export function isCapacitorNative(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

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

export async function syncDailyReminderNotification(prefs: Prefs): Promise<void> {
  if (!isCapacitorNative()) return;
  try {
    const { LocalNotifications } = await import('@capacitor/local-notifications');
    await LocalNotifications.cancel({ notifications: [{ id: DAILY_REMINDER_NOTIF_ID }] });
    if (!prefs.reminder_enabled) return;
    if (!(await ensureNotifPermission())) return;
    await LocalNotifications.schedule({
      notifications: [
        {
          id: DAILY_REMINDER_NOTIF_ID,
          title: 'The Other · 每日习惯提醒',
          body: '今天还有习惯待打卡，花 1 分钟保持你的连续节律吧。',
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

async function scheduleFocusNotification(secsFromNow: number, title: string, isBreak: boolean): Promise<void> {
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

function createSeedStore(): StoreData {
  const t = todayDate();
  const d0 = toDateStr(t);
  const d1 = toDateStr(addDays(t, 1));
  const d2 = toDateStr(addDays(t, 2));
  const dm1 = toDateStr(addDays(t, -1));
  const dm2 = toDateStr(addDays(t, -2));
  const dm3 = toDateStr(addDays(t, -3));
  const dm4 = toDateStr(addDays(t, -4));
  const dm5 = toDateStr(addDays(t, -5));

  return {
    schema: 5,
    theme: 'ink',
    next_id: 6,
    next_habit_id: 5,
    disabled: [],
    fields: [],
    projects: [
      { id: 'proj-work', name: '工作研发', color: '#7C6FF7', order: 1 },
      { id: 'proj-life', name: '个人生活', color: '#34D399', order: 2 },
      { id: 'proj-read', name: '阅读研究', color: '#FBBF24', order: 3 },
    ],
    habits: [
      {
        id: 1,
        name: '深度阅读 30 分钟',
        marks: [dm5, dm4, dm3, dm2, dm1, d0],
        created: Date.now() - 86400000 * 30,
        archived: false,
        ended: null,
        order: 1,
        weekly: 5,
        daily_target: 1,
        counts: { [d0]: 1, [dm1]: 1, [dm2]: 1 },
        notes: { [d0]: '读完《设计心理学》第四章' },
        focus_mins: { [d0]: 30, [dm1]: 25 },
        schedule_days: [],
        skips: [],
      },
      {
        id: 2,
        name: '喝水 8 杯',
        marks: [dm3, dm2, dm1],
        created: Date.now() - 86400000 * 20,
        archived: false,
        ended: null,
        order: 2,
        weekly: 0,
        daily_target: 8,
        counts: { [d0]: 5, [dm1]: 8, [dm2]: 8, [dm3]: 8 },
        notes: {},
        focus_mins: {},
        schedule_days: [],
        skips: [],
      },
      {
        id: 3,
        name: '力量训练与拉伸',
        marks: [dm4, dm2],
        created: Date.now() - 86400000 * 25,
        archived: false,
        ended: null,
        order: 3,
        weekly: 3,
        daily_target: 1,
        counts: {},
        notes: {},
        focus_mins: { [dm2]: 45 },
        schedule_days: [1, 3, 5],
        skips: [],
      },
      {
        id: 4,
        name: '早睡（23:30 前）',
        marks: [dm5, dm3, dm1],
        created: Date.now() - 86400000 * 40,
        archived: true,
        ended: dm1,
        order: 4,
        weekly: 0,
        daily_target: 1,
        counts: {},
        notes: {},
        focus_mins: {},
        schedule_days: [],
        skips: [],
      },
    ],
    tasks: [
      {
        id: 1,
        title: '完成 The Other v2 架构评审与视觉验收',
        notes: '检查暗色/亮色主题对比度、DPI 渲染与日历拖拽手感。',
        done: false,
        created: Date.now() - 86400000 * 2,
        updated: Date.now(),
        completed: null,
        order: 1,
        fields: { due: d0, priority: '高', tags: ['设计', '核心'] },
        subtasks: [
          { text: '核对侧边栏标签与快捷键', done: true },
          { text: '验证跨天任务在日历月视图渲染', done: false },
          { text: '确认后台专注计时器通知正常', done: false },
        ],
        repeat: null,
        due_time: '18:00',
        project_id: 'proj-work',
        focus_mins: 25,
      },
      {
        id: 2,
        title: '精读《意识形态的崇高客体》第三章',
        notes: '整理关于拉康「大他者」与符号秩序的读书笔记。',
        done: false,
        created: Date.now() - 86400000 * 3,
        updated: Date.now(),
        completed: null,
        order: 2,
        fields: { start: d0, due: d2, priority: '中', tags: ['拉康', '阅读'] },
        subtasks: [],
        repeat: null,
        due_time: null,
        project_id: 'proj-read',
        focus_mins: 50,
      },
      {
        id: 3,
        title: '预约年度体检并同步日程',
        notes: '',
        done: false,
        created: Date.now() - 86400000 * 5,
        updated: Date.now(),
        completed: null,
        order: 3,
        fields: { due: dm1, priority: '高', tags: ['健康'] },
        subtasks: [],
        repeat: null,
        due_time: '10:00',
        project_id: 'proj-life',
        focus_mins: 0,
      },
      {
        id: 4,
        title: '整理下周工作复盘与 OKR 进度',
        notes: '',
        done: false,
        created: Date.now() - 86400000,
        updated: Date.now(),
        completed: null,
        order: 4,
        fields: { due: d1, priority: '中', tags: ['复盘'] },
        subtasks: [],
        repeat: 'weekly',
        due_time: null,
        project_id: 'proj-work',
        focus_mins: 0,
      },
      {
        id: 5,
        title: '调研桌面端与手机端数据同步方案',
        notes: '',
        done: false,
        created: Date.now() - 86400000,
        updated: Date.now(),
        completed: null,
        order: 5,
        fields: { priority: '低', tags: ['灵感'] },
        subtasks: [],
        repeat: null,
        due_time: null,
        project_id: null,
        focus_mins: 0,
      },
    ],
    focus_sessions: [
      {
        id: 'fs-1',
        started_at: Date.now() - 7200000,
        ended_at: Date.now() - 5700000,
        duration_mins: 25,
        mode: 'countdown',
        target_kind: 'task',
        target_id: 1,
        target_title: '完成 The Other v2 架构评审与视觉验收',
      },
      {
        id: 'fs-2',
        started_at: Date.now() - 3600000,
        ended_at: Date.now() - 1800000,
        duration_mins: 30,
        mode: 'countdown',
        target_kind: 'habit',
        target_id: 1,
        target_title: '深度阅读 30 分钟',
      },
    ],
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

function sanitizeStore(d: StoreData) {
  d.schema = 5;
  d.tasks = d.tasks ?? [];
  d.habits = d.habits ?? [];
  d.projects = d.projects ?? [];
  d.focus_sessions = d.focus_sessions ?? [];
  d.fields = d.fields ?? [];
  d.disabled = d.disabled ?? [];
  const defaultPrefs = createSeedStore().prefs;
  d.prefs = { ...defaultPrefs, ...(d.prefs ?? {}) };
  if (!d.prefs.theme_mode) {
    d.prefs.theme_mode = d.theme === 'paper' ? 'light' : 'dark';
  }
  const maxTid = d.tasks.reduce((m, t) => Math.max(m, t.id), 0);
  if (!d.next_id || d.next_id <= maxTid) d.next_id = maxTid + 1;
  const maxHid = d.habits.reduce((m, h) => Math.max(m, h.id), 0);
  if (!d.next_habit_id || d.next_habit_id <= maxHid) d.next_habit_id = maxHid + 1;

  for (const h of d.habits) {
    h.marks = Array.from(new Set((h.marks ?? []).filter((m) => parseDateStr(m) !== null))).sort();
    h.counts = h.counts ?? {};
    h.notes = h.notes ?? {};
    h.focus_mins = h.focus_mins ?? {};
    h.schedule_days = h.schedule_days ?? [];
    h.skips = h.skips ?? [];
    h.daily_target = Math.max(1, Math.min(99, h.daily_target || 1));
  }
  for (const t of d.tasks) {
    t.fields = t.fields ?? {};
    t.subtasks = t.subtasks ?? [];
    t.focus_mins = t.focus_mins ?? 0;
  }
}

// ───────────────────────────── Engine State ─────────────────────────────

let storeData: StoreData | null = null;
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
  target: { kind: 'free', id: null, title: '自由专注' },
  lastCompletedMins: 0,
};

let focusInterval: ReturnType<typeof setInterval> | null = null;
const focusListeners = new Set<(s: FocusSnapshot) => void>();
const completedListeners = new Set<(e: FocusCompletedEvent) => void>();
const storeListeners = new Set<() => void>();

function loadData(): StoreData {
  if (!storeData) {
    try {
      const saved = localStorage.getItem(STORE_KEY) ?? localStorage.getItem(STORE_BAK_KEY);
      storeData = saved ? (JSON.parse(saved) as StoreData) : createSeedStore();
      sanitizeStore(storeData);
    } catch {
      storeData = createSeedStore();
    }
  }
  return storeData;
}

function saveData() {
  if (!storeData) return;
  try {
    const prev = localStorage.getItem(STORE_KEY);
    if (prev) localStorage.setItem(STORE_BAK_KEY, prev);
    localStorage.setItem(STORE_KEY, JSON.stringify(storeData));
  } catch {
    // ignore storage quota
  }
}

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
  const mins = elapsedSecs >= 60 ? Math.max(1, Math.round(elapsedSecs / 60)) : 0;
  const session: FocusSession = {
    id: `fs-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    started_at: focusRt.sessionStartedMs || Date.now() - elapsedSecs * 1000,
    ended_at: Date.now(),
    duration_mins: mins,
    mode: focusRt.mode,
    target_kind: focusRt.target.kind,
    target_id: focusRt.target.id,
    target_title: focusRt.target.title,
  };

  let autoChecked = false;
  if (focusRt.mode !== 'break' && mins >= 1) {
    const d = loadData();
    const todayKey = toDateStr(todayDate());
    if (focusRt.target.kind === 'habit' && focusRt.target.id != null) {
      const h = d.habits.find((x) => x.id === focusRt.target.id);
      if (h) {
        h.focus_mins[todayKey] = (h.focus_mins[todayKey] ?? 0) + mins;
        if (!h.marks.includes(todayKey)) {
          stepHabitInternal(h, todayKey, 1);
          autoChecked = true;
        }
      }
    } else if (focusRt.target.kind === 'task' && focusRt.target.id != null) {
      const t = d.tasks.find((x) => x.id === focusRt.target.id);
      if (t) {
        t.focus_mins = (t.focus_mins ?? 0) + mins;
        t.updated = Date.now();
      }
    }
    d.focus_sessions.push(session);
    if (d.focus_sessions.length > 2000) d.focus_sessions.splice(0, d.focus_sessions.length - 2000);
    saveData();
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

// Re-sync wall-clock timer immediately when user unlocks phone / resumes app
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && focusRt.phase === 'running') {
      tickFocus();
    }
  });
}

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

function buildPayload(): FullStatePayload {
  const data = structuredClone(loadData());
  return {
    data,
    load_state: { kind: 'loaded' },
    last_error: null,
    history: {
      can_undo: undoStack.length > 0,
      can_redo: redoStack.length > 0,
      undo_label: undoStack.at(-1)?.label ?? null,
      redo_label: redoStack.at(-1)?.label ?? null,
    },
    focus: getFocusSnapshot(),
    paths: {
      data_dir: isCapacitorNative() ? '手机本地存储 (LocalStorage / 导出可分享)' : '浏览器本地存储',
      exports_dir: isCapacitorNative() ? '系统分享 / 文件下载' : '浏览器下载目录',
      store_file: isCapacitorNative() ? 'App 沙盒本地库 (兼容桌面端 store.json)' : 'localStorage',
    },
    hotkey_active: false,
    autostart_enabled: false,
  };
}

function mutate(label: string, toast: string | null, fn: (d: StoreData) => void): MutationResult {
  const d = loadData();
  undoStack.push({ label, snap: JSON.stringify(d) });
  if (undoStack.length > 50) undoStack.shift();
  redoStack.length = 0;
  fn(d);
  saveData();
  return { state: buildPayload(), toast, undoable: true };
}

// ───────────────────────────── Markdown / CSV / JSON Export & Import ─────────────────────────────

function escMd(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function renderMarkdownReport(data: StoreData, days: number): string {
  const end = todayDate();
  const start = addDays(end, -(Math.max(1, days) - 1));
  const startStr = toDateStr(start);
  const endStr = toDateStr(end);
  const projMap = new Map(data.projects.map((p) => [p.id, p.name]));

  let out =
    days <= 1
      ? `# The Other 日报 (${endStr})\n\n`
      : `# The Other 周期报告 (${startStr} ~ ${endStr})\n\n`;

  out += '## 习惯打卡\n\n| 习惯 | 区间打卡 | 当前连续 | 历史最长 | 状态 |\n| --- | ---: | ---: | ---: | --- |\n';
  for (const h of data.habits) {
    const rangeHits = h.marks.filter((m) => m >= startStr && m <= endStr).length;
    out += `| ${escMd(h.name)} | ${rangeHits} 天 | ${habitStreak(h, end)} 天 | ${habitBestStreak(h)} 天 | ${h.archived ? '已结束' : '进行中'} |\n`;
  }

  const openTasks = data.tasks.filter((t) => !t.done);
  const doneTasks = data.tasks.filter((t) => t.done);
  out += `\n## 待办任务（未完成 ${openTasks.length} / 已完成 ${doneTasks.length}）\n\n`;
  for (const t of openTasks) {
    const p = t.project_id && projMap.has(t.project_id) ? `[${projMap.get(t.project_id)}] ` : '';
    out += `- [ ] ${p}${escMd(t.title)}\n`;
  }
  for (const t of doneTasks) {
    out += `- [x] ${escMd(t.title)}\n`;
  }
  const totalFocus = data.focus_sessions.reduce((s, x) => s + (x.duration_mins || 0), 0);
  out += `\n## 专注统计\n\n- 累计专注：${data.focus_sessions.length} 次，共 ${totalFocus} 分钟\n`;
  return out;
}

function csvCell(s: string): string {
  return /[,"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function renderTasksCsv(data: StoreData): string {
  const projMap = new Map(data.projects.map((p) => [p.id, p.name]));
  let out = '\uFEFFID,标题,状态,清单,开始日期,截止日期,时间,优先级,标签,专注分钟,备注\n';
  for (const t of data.tasks) {
    const sp = taskSpan(t);
    const row = [
      String(t.id),
      t.title,
      t.done ? '已完成' : '未完成',
      (t.project_id && projMap.get(t.project_id)) || '收集箱',
      sp ? toDateStr(sp[0]) : '',
      sp ? toDateStr(sp[1]) : '',
      t.due_time ?? '',
      typeof t.fields?.priority === 'string' ? t.fields.priority : '',
      Array.isArray(t.fields?.tags) ? t.fields.tags.join(';') : '',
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

// Keep last selected browser/mobile file content for preview -> confirm import
let pendingImportRaw: { name: string; content: string } | null = null;

// ───────────────────────────── Exported Engine ─────────────────────────────

export const mobileEngine = {
  getState(): FullStatePayload {
    const payload = buildPayload();
    syncDailyReminderNotification(payload.data.prefs).catch(() => {});
    return payload;
  },

  createTask(input: TaskInput): MutationResult {
    triggerHaptic('light');
    return mutate(`新建任务「${input.title.trim()}」`, null, (d) => {
      const id = d.next_id++;
      const fields: Record<string, unknown> = { ...(input.extra_fields ?? {}) };
      if (input.start && input.due && input.start !== input.due) {
        fields.start = input.start;
        fields.due = input.due;
      } else if (input.due || input.start) {
        fields.due = input.due ?? input.start;
      }
      if (input.priority) fields.priority = input.priority;
      if (input.tags?.length) fields.tags = input.tags;
      const startDate = parseDateStr(input.start ?? input.due);
      const t: Task = {
        id,
        title: input.title.trim(),
        notes: input.notes ?? '',
        done: false,
        created: Date.now(),
        updated: Date.now(),
        completed: null,
        order: d.tasks.reduce((m, x) => Math.max(m, x.order), 0) + 1,
        fields,
        subtasks: (input.subtasks ?? []).filter((s) => s.text.trim()),
        repeat: input.repeat ?? null,
        repeat_extra: input.repeat_extra ?? null,
        repeat_anchor_day: (input.repeat || input.repeat_extra) && startDate ? startDate.getDate() : null,
        due_time: input.due_time ?? null,
        project_id: input.project_id ?? null,
        focus_mins: 0,
      };
      d.tasks.push(t);
    });
  },

  updateTask(id: number, input: TaskInput): MutationResult {
    return mutate(`编辑任务「${input.title.trim()}」`, null, (d) => {
      const t = d.tasks.find((x) => x.id === id);
      if (!t) return;
      t.title = input.title.trim();
      t.notes = input.notes ?? '';
      t.updated = Date.now();
      t.project_id = input.project_id ?? null;
      t.due_time = input.due_time ?? null;
      t.repeat = input.repeat ?? null;
      t.repeat_extra = input.repeat_extra ?? null;
      t.subtasks = (input.subtasks ?? []).filter((s) => s.text.trim());
      delete t.fields.start;
      delete t.fields.due;
      if (input.start && input.due && input.start !== input.due) {
        t.fields.start = input.start;
        t.fields.due = input.due;
      } else if (input.due || input.start) {
        t.fields.due = input.due ?? input.start;
      }
      if (input.priority) t.fields.priority = input.priority;
      else delete t.fields.priority;
      if (input.tags?.length) t.fields.tags = input.tags;
      else delete t.fields.tags;
      const startDate = parseDateStr(input.start ?? input.due);
      if ((t.repeat || t.repeat_extra) && startDate) {
        t.repeat_anchor_day = startDate.getDate();
      }
      if (input.extra_fields) {
        for (const [k, v] of Object.entries(input.extra_fields)) {
          if (!['start', 'due', 'priority', 'tags'].includes(k)) {
            if (v == null) delete t.fields[k];
            else t.fields[k] = v;
          }
        }
      }
    });
  },

  toggleTask(id: number): MutationResult {
    triggerHaptic('medium');
    const existing = loadData().tasks.find((t) => t.id === id);
    const willRepeat = Boolean(existing && !existing.done && (existing.repeat || existing.repeat_extra));
    const toast = existing
      ? existing.done
        ? `已重新打开「${existing.title}」`
        : willRepeat
          ? `已完成「${existing.title}」，已生成下一期`
          : `已完成「${existing.title}」`
      : null;
    return mutate(`切换任务「${existing?.title ?? ''}」`, toast, (d) => {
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
    });
  },

  deleteTask(id: number): MutationResult {
    const title = loadData().tasks.find((t) => t.id === id)?.title ?? '';
    return mutate(`删除任务「${title}」`, `已删除「${title}」`, (d) => {
      d.tasks = d.tasks.filter((t) => t.id !== id);
    });
  },

  reorderTask(id: number, targetOrder: number): MutationResult {
    return mutate('调整任务排序', null, (d) => {
      const t = d.tasks.find((x) => x.id === id);
      if (t) {
        t.order = targetOrder;
        t.updated = Date.now();
      }
    });
  },

  restageTask(id: number, stage: string): MutationResult {
    triggerHaptic('light');
    const t = todayDate();
    const map: Record<string, [string, Date | null]> = {
      today: ['移至今天', t],
      tomorrow: ['移至明天', addDays(t, 1)],
      later: ['移至之后', addDays(t, 3)],
      unscheduled: ['移至待安排', null],
    };
    const [lbl, dest] = map[stage] ?? ['移动任务', null];
    return mutate(lbl, `已${lbl}`, (d) => {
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
      }
      item.updated = Date.now();
    });
  },

  rescheduleTask(id: number, dateStr: string | null): MutationResult {
    return mutate('调整任务日期', null, (d) => {
      const item = d.tasks.find((x) => x.id === id);
      if (!item) return;
      const sp = taskSpan(item);
      const spanDays = sp ? Math.max(0, diffDays(sp[1], sp[0])) : 0;
      delete item.fields.start;
      delete item.fields.due;
      const dest = parseDateStr(dateStr);
      if (dest) {
        if (spanDays === 0) item.fields.due = toDateStr(dest);
        else {
          item.fields.start = toDateStr(dest);
          item.fields.due = toDateStr(addDays(dest, spanDays));
        }
      }
      item.updated = Date.now();
    });
  },

  clearCompletedTasks(): MutationResult {
    const count = loadData().tasks.filter((t) => t.done).length;
    return mutate(`清除 ${count} 条已完成任务`, `已清除 ${count} 条已完成任务`, (d) => {
      d.tasks = d.tasks.filter((t) => !t.done);
    });
  },

  createHabit(input: HabitInput): MutationResult {
    triggerHaptic('light');
    return mutate(`新建习惯「${input.name.trim()}」`, null, (d) => {
      const h: Habit = {
        id: d.next_habit_id++,
        name: input.name.trim(),
        marks: [],
        created: Date.now(),
        archived: false,
        ended: null,
        order: d.habits.reduce((m, x) => Math.max(m, x.order), 0) + 1,
        weekly: Math.min(7, input.weekly ?? 0),
        daily_target: Math.max(1, Math.min(99, input.daily_target ?? 1)),
        counts: {},
        notes: {},
        focus_mins: {},
        schedule_days: (input.schedule_days ?? []).filter((x) => x >= 1 && x <= 7).sort((a, b) => a - b),
        skips: [],
      };
      d.habits.push(h);
    });
  },

  updateHabit(id: number, input: HabitInput): MutationResult {
    return mutate(`编辑习惯「${input.name.trim()}」`, null, (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (!h) return;
      h.name = input.name.trim();
      h.weekly = Math.min(7, input.weekly ?? 0);
      h.schedule_days = (input.schedule_days ?? []).filter((x) => x >= 1 && x <= 7).sort((a, b) => a - b);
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
    });
  },

  toggleHabitDay(id: number, dateKey: string): MutationResult {
    triggerHaptic('medium');
    const name = loadData().habits.find((h) => h.id === id)?.name ?? '';
    return mutate(`打卡「${name}」`, null, (d) => {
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
    });
  },

  stepHabitCount(id: number, dateKey: string, delta: number): MutationResult {
    triggerHaptic('light');
    return mutate('调整打卡次数', null, (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (h) stepHabitInternal(h, dateKey, delta);
    });
  },

  setHabitNote(id: number, dateKey: string, note: string): MutationResult {
    return mutate('更新打卡备注', null, (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (!h) return;
      if (note.trim()) h.notes[dateKey] = note.trim();
      else delete h.notes[dateKey];
    });
  },

  toggleHabitSkip(id: number, dateKey: string): MutationResult {
    return mutate('切换休息日', '已更新休息日标记', (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (!h) return;
      h.skips = h.skips ?? [];
      if (h.skips.includes(dateKey)) h.skips = h.skips.filter((x) => x !== dateKey);
      else h.skips.push(dateKey);
    });
  },

  archiveHabit(id: number): MutationResult {
    const name = loadData().habits.find((h) => h.id === id)?.name ?? '';
    return mutate(`结束习惯「${name}」`, `已结束「${name}」，历史保留在记录页`, (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (h) {
        h.archived = true;
        h.ended = toDateStr(todayDate());
      }
    });
  },

  resumeHabit(id: number): MutationResult {
    const name = loadData().habits.find((h) => h.id === id)?.name ?? '';
    return mutate(`恢复习惯「${name}」`, `已恢复「${name}」至今日打卡`, (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (h) {
        h.archived = false;
        h.ended = null;
      }
    });
  },

  deleteHabit(id: number): MutationResult {
    const name = loadData().habits.find((h) => h.id === id)?.name ?? '';
    return mutate(`删除习惯「${name}」`, `已删除习惯「${name}」`, (d) => {
      d.habits = d.habits.filter((h) => h.id !== id);
    });
  },

  reorderHabits(orderedIds: number[]): MutationResult {
    return mutate('调整习惯排序', null, (d) => {
      orderedIds.forEach((id, i) => {
        const h = d.habits.find((x) => x.id === id);
        if (h) h.order = i + 1;
      });
    });
  },

  importTaskToHabit(taskId: number): MutationResult {
    const title = loadData().tasks.find((t) => t.id === taskId)?.title ?? '';
    return mutate(`将任务「${title}」转为习惯`, `已将「${title}」移入习惯打卡`, (d) => {
      const t = d.tasks.find((x) => x.id === taskId);
      if (!t) return;
      d.tasks = d.tasks.filter((x) => x.id !== taskId);
      d.habits.push({
        id: d.next_habit_id++,
        name: t.title,
        marks: [],
        created: Date.now(),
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
    });
  },

  createProject(name: string, color: string): MutationResult {
    return mutate(`新建清单「${name.trim()}」`, null, (d) => {
      d.projects.push({
        id: `proj-${Math.random().toString(36).slice(2, 10)}`,
        name: name.trim(),
        color: color || '#7C6FF7',
        order: d.projects.reduce((m, p) => Math.max(m, p.order), 0) + 1,
      });
    });
  },

  updateProject(id: string, name: string, color: string): MutationResult {
    return mutate(`重命名清单「${name.trim()}」`, null, (d) => {
      const p = d.projects.find((x) => x.id === id);
      if (p) {
        p.name = name.trim();
        if (color) p.color = color;
      }
    });
  },

  deleteProject(id: string): MutationResult {
    return mutate('删除清单', '已删除清单，任务移回收集箱', (d) => {
      d.projects = d.projects.filter((p) => p.id !== id);
      d.tasks.forEach((t) => {
        if (t.project_id === id) t.project_id = null;
      });
    });
  },

  undo(): MutationResult {
    const entry = undoStack.pop();
    if (!entry) throw new Error('没有可撤销的操作');
    redoStack.push({ label: entry.label, snap: JSON.stringify(loadData()) });
    storeData = JSON.parse(entry.snap) as StoreData;
    saveData();
    return { state: buildPayload(), toast: `已撤销：${entry.label}`, undoable: false };
  },

  redo(): MutationResult {
    const entry = redoStack.pop();
    if (!entry) throw new Error('没有可重做的操作');
    undoStack.push({ label: entry.label, snap: JSON.stringify(loadData()) });
    storeData = JSON.parse(entry.snap) as StoreData;
    saveData();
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
    focusRt.mode = (mode === 'stopwatch' || mode === 'break' ? mode : 'countdown') as FocusSnapshot['mode'];
    focusRt.totalSecs = secs;
    focusRt.accumulatedSecs = 0;
    focusRt.startedAtMs = Date.now();
    focusRt.sessionStartedMs = Date.now();
    focusRt.target = { kind: targetKind, id: targetId, title: targetTitle || '自由专注' };
    focusRt.phase = 'running';
    focusRt.lastCompletedMins = 0;
    ensureFocusTicking();
    if (focusRt.mode !== 'stopwatch') {
      scheduleFocusNotification(secs, focusRt.target.title, focusRt.mode === 'break');
    }
    emitFocusState();
    return getFocusSnapshot();
  },

  focusPause(): FocusSnapshot {
    if (focusRt.phase === 'running') {
      focusRt.accumulatedSecs = focusElapsedSecs();
      focusRt.startedAtMs = null;
      focusRt.phase = 'paused';
      ensureFocusTicking();
      cancelFocusNotification();
      emitFocusState();
    }
    return getFocusSnapshot();
  },

  focusResume(): FocusSnapshot {
    if (focusRt.phase === 'paused') {
      focusRt.startedAtMs = Date.now();
      focusRt.phase = 'running';
      ensureFocusTicking();
      if (focusRt.mode !== 'stopwatch') {
        const rem = Math.max(1, focusRt.totalSecs - focusRt.accumulatedSecs);
        scheduleFocusNotification(rem, focusRt.target.title, focusRt.mode === 'break');
      }
      emitFocusState();
    }
    return getFocusSnapshot();
  },

  focusCancel(): FocusSnapshot {
    focusRt.phase = 'idle';
    focusRt.accumulatedSecs = 0;
    focusRt.startedAtMs = null;
    focusRt.lastCompletedMins = 0;
    ensureFocusTicking();
    cancelFocusNotification();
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
      const el = focusElapsedSecs();
      focusRt.accumulatedSecs = el;
      focusRt.startedAtMs = null;
      focusRt.phase = 'finished';
      focusRt.lastCompletedMins = el >= 60 ? Math.max(1, Math.round(el / 60)) : 0;
      ensureFocusTicking();
      cancelFocusNotification();
      finalizeFocusSession(el);
      emitFocusState();
    }
    return buildPayload();
  },

  focusSetTarget(targetKind: string, targetId: number | null, targetTitle: string): FocusSnapshot {
    focusRt.target = { kind: targetKind, id: targetId, title: targetTitle || '自由专注' };
    emitFocusState();
    return getFocusSnapshot();
  },

  updatePrefs(patch: Partial<Prefs>): FullStatePayload {
    const d = loadData();
    Object.assign(d.prefs, patch);
    if (patch.theme_mode) {
      d.theme = patch.theme_mode === 'light' ? 'paper' : 'ink';
    }
    saveData();
    if (
      patch.reminder_enabled !== undefined ||
      patch.reminder_hour !== undefined ||
      patch.reminder_min !== undefined
    ) {
      syncDailyReminderNotification(d.prefs).catch(() => {});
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

  importPendingJson(mode: 'merge' | 'replace'): [MutationResult, ImportSummary] {
    if (!pendingImportRaw) throw new Error('请先选择 JSON 备份文件');
    const incoming = JSON.parse(pendingImportRaw.content) as StoreData;
    sanitizeStore(incoming);

    const summary: ImportSummary = {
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
          summary.added_tasks = incoming.tasks.length;
          summary.added_habits = incoming.habits.length;
          summary.added_projects = incoming.projects.length;
          summary.added_sessions = incoming.focus_sessions.length;
          const keepPrefs = d.prefs;
          Object.assign(d, incoming, { prefs: keepPrefs });
          return;
        }
        // Merge custom fields, projects, tasks, habits, focus sessions
        const fieldKeys = new Set(d.fields.map((f) => f.key));
        for (const f of incoming.fields) {
          if (!fieldKeys.has(f.key)) d.fields.push(f);
        }
        const projIds = new Set(d.projects.map((p) => p.id));
        for (const p of incoming.projects) {
          if (!projIds.has(p.id)) {
            projIds.add(p.id);
            d.projects.push(p);
            summary.added_projects++;
          }
        }
        const sigs = new Set(d.tasks.map(taskSignature));
        let nextOrder = d.tasks.reduce((m, t) => Math.max(m, t.order), 0);
        for (const t of incoming.tasks) {
          const sig = taskSignature(t);
          if (sigs.has(sig)) continue;
          sigs.add(sig);
          t.id = d.next_id++;
          t.order = ++nextOrder;
          d.tasks.push(t);
          summary.added_tasks++;
        }
        let nextHOrder = d.habits.reduce((m, h) => Math.max(m, h.order), 0);
        for (const h of incoming.habits) {
          const existing = d.habits.find((x) => x.name.trim() === h.name.trim());
          if (existing) {
            existing.marks = Array.from(new Set([...existing.marks, ...h.marks])).sort();
            for (const [k, v] of Object.entries(h.counts ?? {})) {
              existing.counts[k] = Math.max(existing.counts[k] ?? 0, v);
            }
            for (const [k, v] of Object.entries(h.notes ?? {})) {
              if (!existing.notes[k]) existing.notes[k] = v;
            }
            for (const [k, v] of Object.entries(h.focus_mins ?? {})) {
              existing.focus_mins[k] = Math.max(existing.focus_mins[k] ?? 0, v);
            }
            existing.skips = Array.from(new Set([...(existing.skips ?? []), ...(h.skips ?? [])])).sort();
            summary.merged_habits++;
          } else {
            h.id = d.next_habit_id++;
            h.order = ++nextHOrder;
            d.habits.push(h);
            summary.added_habits++;
          }
        }
        const sids = new Set(d.focus_sessions.map((s) => s.id));
        for (const s of incoming.focus_sessions) {
          if (!sids.has(s.id)) {
            sids.add(s.id);
            d.focus_sessions.push(s);
            summary.added_sessions++;
          }
        }
        sanitizeStore(d);
      }
    );
    pendingImportRaw = null;
    res.toast = `导入完成：新增 ${summary.added_tasks} 条任务、${summary.added_habits} 个习惯（合并 ${summary.merged_habits} 个）`;
    return [res, summary];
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
