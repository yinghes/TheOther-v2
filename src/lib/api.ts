/**
 * Unified backend bridge: invokes real Tauri v2 Rust commands when running inside desktop app,
 * and gracefully falls back to an interactive in-browser engine when previewed in plain browser.
 */
import type {
  FocusCompletedEvent,
  FocusSnapshot,
  FullStatePayload,
  Habit,
  HabitInput,
  ImportPreview,
  ImportSummary,
  MutationResult,
  Prefs,
  StoreData,
  Task,
  TaskInput,
} from './types';
import { addDays, todayDate, toDateStr } from './date';

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

// ───────────────────────────── Browser Preview Fallback ─────────────────────────────

const MOCK_KEY = 'theother_v2_preview_store';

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
        title: '调研桌面端本地备份与加密方案',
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

let mockData: StoreData | null = null;
const mockUndo: Array<{ label: string; snap: string }> = [];
const mockRedo: Array<{ label: string; snap: string }> = [];
let mockFocus: FocusSnapshot = {
  phase: 'idle',
  mode: 'countdown',
  total_secs: 1500,
  elapsed_secs: 0,
  remaining_secs: 1500,
  target: { kind: 'free', id: null, title: '自由专注' },
  last_completed_mins: 0,
};
let mockTimerHandle: ReturnType<typeof setInterval> | null = null;
const mockFocusListeners = new Set<(s: FocusSnapshot) => void>();

function getMockData(): StoreData {
  if (!mockData) {
    try {
      const saved = localStorage.getItem(MOCK_KEY);
      mockData = saved ? (JSON.parse(saved) as StoreData) : createSeedStore();
    } catch {
      mockData = createSeedStore();
    }
  }
  return mockData;
}

function saveMock() {
  if (!mockData) return;
  try {
    localStorage.setItem(MOCK_KEY, JSON.stringify(mockData));
  } catch {
    // ignore
  }
}

function mockPayload(): FullStatePayload {
  const data = structuredClone(getMockData());
  return {
    data,
    load_state: { kind: 'loaded' },
    last_error: null,
    history: {
      can_undo: mockUndo.length > 0,
      can_redo: mockRedo.length > 0,
      undo_label: mockUndo.at(-1)?.label ?? null,
      redo_label: mockRedo.at(-1)?.label ?? null,
    },
    focus: structuredClone(mockFocus),
    paths: {
      data_dir: '%APPDATA%\\TheOther',
      exports_dir: '%APPDATA%\\TheOther\\exports',
      store_file: '%APPDATA%\\TheOther\\store.json',
    },
    hotkey_active: true,
    autostart_enabled: data.prefs.launch_at_startup,
  };
}

function mockMutate(label: string, toast: string | null, fn: (d: StoreData) => void): MutationResult {
  const d = getMockData();
  mockUndo.push({ label, snap: JSON.stringify(d) });
  if (mockUndo.length > 50) mockUndo.shift();
  mockRedo.length = 0;
  fn(d);
  saveMock();
  return { state: mockPayload(), toast, undoable: true };
}

function emitMockFocus() {
  const copy = structuredClone(mockFocus);
  mockFocusListeners.forEach((cb) => cb(copy));
}

function ensureMockTimer() {
  if (mockTimerHandle) clearInterval(mockTimerHandle);
  if (mockFocus.phase === 'running') {
    mockTimerHandle = setInterval(() => {
      if (mockFocus.phase !== 'running') return;
      mockFocus.elapsed_secs += 1;
      if (mockFocus.mode !== 'stopwatch') {
        mockFocus.remaining_secs = Math.max(0, mockFocus.total_secs - mockFocus.elapsed_secs);
        if (mockFocus.remaining_secs <= 0) {
          mockFocus.phase = 'finished';
          mockFocus.last_completed_mins = Math.round(mockFocus.total_secs / 60);
          if (mockTimerHandle) clearInterval(mockTimerHandle);
        }
      }
      emitMockFocus();
    }, 1000);
  }
}

// ───────────────────────────── Exported API ─────────────────────────────

export const api = {
  async getState(): Promise<FullStatePayload> {
    if (isTauri()) return tauriInvoke('get_state');
    return mockPayload();
  },

  async createTask(input: TaskInput): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('create_task', { input });
    return mockMutate(`新建任务「${input.title}」`, null, (d) => {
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
        subtasks: input.subtasks ?? [],
        repeat: input.repeat ?? null,
        repeat_extra: input.repeat_extra ?? null,
        due_time: input.due_time ?? null,
        project_id: input.project_id ?? null,
        focus_mins: 0,
      };
      d.tasks.push(t);
    });
  },

  async updateTask(id: number, input: TaskInput): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('update_task', { id, input });
    return mockMutate(`编辑任务「${input.title}」`, null, (d) => {
      const t = d.tasks.find((x) => x.id === id);
      if (!t) return;
      t.title = input.title.trim();
      t.notes = input.notes ?? '';
      t.updated = Date.now();
      t.project_id = input.project_id ?? null;
      t.due_time = input.due_time ?? null;
      t.repeat = input.repeat ?? null;
      t.repeat_extra = input.repeat_extra ?? null;
      t.subtasks = input.subtasks ?? [];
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
    });
  },

  async toggleTask(id: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('toggle_task', { id });
    const existing = getMockData().tasks.find((t) => t.id === id);
    const toast = existing ? (existing.done ? `已重新打开「${existing.title}」` : `已完成「${existing.title}」`) : null;
    return mockMutate('切换任务状态', toast, (d) => {
      const t = d.tasks.find((x) => x.id === id);
      if (!t) return;
      t.done = !t.done;
      t.completed = t.done ? Date.now() : null;
    });
  },

  async deleteTask(id: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('delete_task', { id });
    const title = getMockData().tasks.find((t) => t.id === id)?.title ?? '';
    return mockMutate(`删除任务「${title}」`, `已删除「${title}」`, (d) => {
      d.tasks = d.tasks.filter((t) => t.id !== id);
    });
  },

  async reorderTask(id: number, targetOrder: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('reorder_task', { id, targetOrder });
    return mockMutate('调整任务排序', null, (d) => {
      const t = d.tasks.find((x) => x.id === id);
      if (t) t.order = targetOrder;
    });
  },

  async restageTask(id: number, stage: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('restage_task', { id, stage });
    const t = todayDate();
    const map: Record<string, string | null> = {
      today: toDateStr(t),
      tomorrow: toDateStr(addDays(t, 1)),
      later: toDateStr(addDays(t, 3)),
      unscheduled: null,
    };
    return mockMutate('移动任务阶段', `已移动任务`, (d) => {
      const item = d.tasks.find((x) => x.id === id);
      if (!item) return;
      delete item.fields.start;
      if (map[stage]) item.fields.due = map[stage];
      else delete item.fields.due;
    });
  },

  async rescheduleTask(id: number, date: string | null): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('reschedule_task', { id, date });
    return mockMutate('调整任务日期', null, (d) => {
      const item = d.tasks.find((x) => x.id === id);
      if (!item) return;
      delete item.fields.start;
      if (date) item.fields.due = date;
      else delete item.fields.due;
    });
  },

  async clearCompletedTasks(): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('clear_completed_tasks');
    return mockMutate('清除已完成任务', '已清除已完成任务', (d) => {
      d.tasks = d.tasks.filter((t) => !t.done);
    });
  },

  async createHabit(input: HabitInput): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('create_habit', { input });
    return mockMutate(`新建习惯「${input.name}」`, null, (d) => {
      const h: Habit = {
        id: d.next_habit_id++,
        name: input.name.trim(),
        marks: [],
        created: Date.now(),
        archived: false,
        ended: null,
        order: d.habits.reduce((m, x) => Math.max(m, x.order), 0) + 1,
        weekly: input.weekly ?? 0,
        daily_target: input.daily_target ?? 1,
        counts: {},
        notes: {},
        focus_mins: {},
        schedule_days: input.schedule_days ?? [],
        skips: [],
      };
      d.habits.push(h);
    });
  },

  async updateHabit(id: number, input: HabitInput): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('update_habit', { id, input });
    return mockMutate(`编辑习惯「${input.name}」`, null, (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (!h) return;
      h.name = input.name.trim();
      h.weekly = input.weekly ?? 0;
      h.daily_target = Math.max(1, input.daily_target ?? 1);
      h.schedule_days = input.schedule_days ?? [];
    });
  },

  async toggleHabitDay(id: number, date: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('toggle_habit_day', { id, date });
    return mockMutate('打卡切换', null, (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (!h) return;
      const idx = h.marks.indexOf(date);
      if (idx >= 0) {
        h.marks.splice(idx, 1);
        delete h.counts[date];
      } else {
        h.marks.push(date);
        h.marks.sort();
        h.counts[date] = Math.max(1, h.daily_target);
      }
    });
  },

  async stepHabitCount(id: number, date: string, delta: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('step_habit_count', { id, date, delta });
    return mockMutate('调整打卡次数', null, (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (!h) return;
      const cur = h.counts[date] ?? (h.marks.includes(date) ? h.daily_target : 0);
      const next = Math.max(0, cur + delta);
      if (next === 0) delete h.counts[date];
      else h.counts[date] = next;
      const has = h.marks.includes(date);
      if (next >= Math.max(1, h.daily_target) && !has) {
        h.marks.push(date);
        h.marks.sort();
      } else if (next < Math.max(1, h.daily_target) && has) {
        h.marks = h.marks.filter((m) => m !== date);
      }
    });
  },

  async setHabitNote(id: number, date: string, note: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('set_habit_note', { id, date, note });
    return mockMutate('更新打卡备注', null, (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (!h) return;
      if (note.trim()) h.notes[date] = note.trim();
      else delete h.notes[date];
    });
  },

  async toggleHabitSkip(id: number, date: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('toggle_habit_skip', { id, date });
    return mockMutate('切换休息日', '已更新休息日标记', (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (!h) return;
      h.skips = h.skips ?? [];
      if (h.skips.includes(date)) h.skips = h.skips.filter((x) => x !== date);
      else h.skips.push(date);
    });
  },

  async archiveHabit(id: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('archive_habit', { id });
    return mockMutate('结束习惯', '已结束习惯，历史保留在记录页', (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (h) {
        h.archived = true;
        h.ended = toDateStr(todayDate());
      }
    });
  },

  async resumeHabit(id: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('resume_habit', { id });
    return mockMutate('恢复习惯', '已恢复至今日打卡', (d) => {
      const h = d.habits.find((x) => x.id === id);
      if (h) {
        h.archived = false;
        h.ended = null;
      }
    });
  },

  async deleteHabit(id: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('delete_habit', { id });
    return mockMutate('删除习惯', '已删除习惯', (d) => {
      d.habits = d.habits.filter((h) => h.id !== id);
    });
  },

  async reorderHabits(orderedIds: number[]): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('reorder_habits', { orderedIds });
    return mockMutate('调整习惯排序', null, (d) => {
      orderedIds.forEach((id, i) => {
        const h = d.habits.find((x) => x.id === id);
        if (h) h.order = i + 1;
      });
    });
  },

  async importTaskToHabit(taskId: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('import_task_to_habit', { taskId });
    return mockMutate('导入任务为习惯', '已移入习惯打卡', (d) => {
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
        order: d.habits.length + 1,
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

  async createProject(name: string, color: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('create_project', { name, color });
    return mockMutate(`新建清单「${name}」`, null, (d) => {
      d.projects.push({
        id: `proj-${Math.random().toString(36).slice(2, 8)}`,
        name: name.trim(),
        color,
        order: d.projects.length + 1,
      });
    });
  },

  async updateProject(id: string, name: string, color: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('update_project', { id, name, color });
    return mockMutate(`编辑清单「${name}」`, null, (d) => {
      const p = d.projects.find((x) => x.id === id);
      if (p) {
        p.name = name.trim();
        p.color = color;
      }
    });
  },

  async deleteProject(id: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('delete_project', { id });
    return mockMutate('删除清单', '已删除清单，任务移回收集箱', (d) => {
      d.projects = d.projects.filter((p) => p.id !== id);
      d.tasks.forEach((t) => {
        if (t.project_id === id) t.project_id = null;
      });
    });
  },

  async undo(): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('undo');
    const entry = mockUndo.pop();
    if (!entry) throw new Error('没有可撤销的操作');
    mockRedo.push({ label: entry.label, snap: JSON.stringify(getMockData()) });
    mockData = JSON.parse(entry.snap) as StoreData;
    saveMock();
    return { state: mockPayload(), toast: `已撤销：${entry.label}`, undoable: false };
  },

  async redo(): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('redo');
    const entry = mockRedo.pop();
    if (!entry) throw new Error('没有可重做的操作');
    mockUndo.push({ label: entry.label, snap: JSON.stringify(getMockData()) });
    mockData = JSON.parse(entry.snap) as StoreData;
    saveMock();
    return { state: mockPayload(), toast: `已重做：${entry.label}`, undoable: false };
  },

  async focusStart(
    mode: string,
    durationMins: number,
    targetKind: string,
    targetId: number | null,
    targetTitle: string
  ): Promise<FocusSnapshot> {
    if (isTauri()) {
      return tauriInvoke('focus_start', {
        mode,
        durationMins,
        targetKind,
        targetId,
        targetTitle,
      });
    }
    mockFocus = {
      phase: 'running',
      mode: mode as FocusSnapshot['mode'],
      total_secs: durationMins * 60,
      elapsed_secs: 0,
      remaining_secs: durationMins * 60,
      target: { kind: targetKind, id: targetId, title: targetTitle || '自由专注' },
      last_completed_mins: 0,
    };
    ensureMockTimer();
    emitMockFocus();
    return structuredClone(mockFocus);
  },

  async focusPause(): Promise<FocusSnapshot> {
    if (isTauri()) return tauriInvoke('focus_pause');
    mockFocus.phase = 'paused';
    ensureMockTimer();
    emitMockFocus();
    return structuredClone(mockFocus);
  },

  async focusResume(): Promise<FocusSnapshot> {
    if (isTauri()) return tauriInvoke('focus_resume');
    mockFocus.phase = 'running';
    ensureMockTimer();
    emitMockFocus();
    return structuredClone(mockFocus);
  },

  async focusCancel(): Promise<FocusSnapshot> {
    if (isTauri()) return tauriInvoke('focus_cancel');
    mockFocus.phase = 'idle';
    mockFocus.elapsed_secs = 0;
    mockFocus.remaining_secs = mockFocus.total_secs;
    ensureMockTimer();
    emitMockFocus();
    return structuredClone(mockFocus);
  },

  async focusDismissFinished(): Promise<FocusSnapshot> {
    if (isTauri()) return tauriInvoke('focus_dismiss_finished');
    mockFocus.phase = 'idle';
    emitMockFocus();
    return structuredClone(mockFocus);
  },

  async focusCompleteEarly(): Promise<FullStatePayload> {
    if (isTauri()) return tauriInvoke('focus_complete_early');
    mockFocus.phase = 'finished';
    mockFocus.last_completed_mins = Math.max(1, Math.round(mockFocus.elapsed_secs / 60));
    ensureMockTimer();
    emitMockFocus();
    return mockPayload();
  },

  async focusSetTarget(
    targetKind: string,
    targetId: number | null,
    targetTitle: string
  ): Promise<FocusSnapshot> {
    if (isTauri()) {
      return tauriInvoke('focus_set_target', { targetKind, targetId, targetTitle });
    }
    mockFocus.target = { kind: targetKind, id: targetId, title: targetTitle || '自由专注' };
    emitMockFocus();
    return structuredClone(mockFocus);
  },

  async updatePrefs(patch: Partial<Prefs>): Promise<FullStatePayload> {
    if (isTauri()) return tauriInvoke('update_prefs', { patch });
    const d = getMockData();
    Object.assign(d.prefs, patch);
    saveMock();
    return mockPayload();
  },

  async previewImportJson(path: string): Promise<ImportPreview> {
    if (isTauri()) return tauriInvoke('preview_import_json', { path });
    throw new Error('仅桌面端支持本地文件导入');
  },

  async importJson(path: string, mode: 'merge' | 'replace'): Promise<[MutationResult, ImportSummary]> {
    if (isTauri()) return tauriInvoke('import_json', { path, mode });
    throw new Error('仅桌面端支持本地文件导入');
  },

  async exportData(kind: 'json' | 'md_daily' | 'md_weekly' | 'csv', destPath?: string | null): Promise<string> {
    if (isTauri()) return tauriInvoke('export_data', { kind, destPath: destPath ?? null });
    return `preview-${kind}.${kind === 'json' ? 'json' : kind === 'csv' ? 'csv' : 'md'}`;
  },

  async openFolder(which: 'data' | 'exports'): Promise<void> {
    if (isTauri()) return tauriInvoke('open_folder', { which });
  },

  async testNotification(): Promise<void> {
    if (isTauri()) return tauriInvoke('test_notification');
  },

  async dismissLoadBanner(): Promise<FullStatePayload> {
    if (isTauri()) return tauriInvoke('dismiss_load_banner');
    return mockPayload();
  },

  async pickOpenJsonFile(): Promise<string | null> {
    if (!isTauri()) return null;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({
      multiple: false,
      title: '选择要导入的 JSON 备份',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    return typeof selected === 'string' ? selected : null;
  },

  async pickSaveFile(defaultName: string, ext: string): Promise<string | null> {
    if (!isTauri()) return null;
    const { save } = await import('@tauri-apps/plugin-dialog');
    const selected = await save({
      defaultPath: defaultName,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    return typeof selected === 'string' ? selected : null;
  },

  async subscribeEvents(handlers: {
    onFocusState: (s: FocusSnapshot) => void;
    onFocusCompleted: (e: FocusCompletedEvent) => void;
    onStoreUpdated: () => void;
    onQuickNewTask: () => void;
  }): Promise<() => void> {
    if (!isTauri()) {
      mockFocusListeners.add(handlers.onFocusState);
      return () => {
        mockFocusListeners.delete(handlers.onFocusState);
      };
    }
    const { listen } = await import('@tauri-apps/api/event');
    const unsubs = await Promise.all([
      listen<FocusSnapshot>('focus:state', (e) => handlers.onFocusState(e.payload)),
      listen<FocusCompletedEvent>('focus:completed', (e) => handlers.onFocusCompleted(e.payload)),
      listen('store:updated', () => handlers.onStoreUpdated()),
      listen('ui:quick-new-task', () => handlers.onQuickNewTask()),
    ]);
    return () => {
      unsubs.forEach((u) => u());
    };
  },
};
