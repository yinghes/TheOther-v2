import { api, isCapacitorNative, syncMobileStatusBar } from './api';
import { playFocusChime } from './sound';
import { parseDateStr, taskTags, todayDate, todayStr } from './date';
import type {
  ContextMenuItem,
  FocusCompletedEvent,
  FocusSnapshot,
  FullStatePayload,
  Habit,
  HabitInput,
  PageId,
  Prefs,
  Project,
  StoreData,
  Task,
  TaskInput,
} from './types';

export interface ToastMessage {
  id: number;
  text: string;
  undoable: boolean;
  tone?: 'default' | 'error' | 'success';
}

export interface ContextMenuState {
  x: number;
  y: number;
  title?: string;
  items: ContextMenuItem[];
}

function detectInitialMobile(): boolean {
  if (typeof window === 'undefined') return false;
  if (isCapacitorNative()) return true;
  return window.matchMedia('(max-width: 767px)').matches;
}

class AppStore {
  loaded = $state(false);
  isMobile = $state(detectInitialMobile());
  todayKey = $state(todayStr());
  payload = $state<FullStatePayload | null>(null);

  // Active navigation & filters
  page = $state<PageId>('checkin');
  selectedProjectId = $state<string | null>(null); // null = all, 'inbox' = uncategorized, or project.id
  searchQuery = $state('');
  listSmartTab = $state<'open' | 'today' | 'overdue' | 'done' | 'all'>('open');
  priorityFilter = $state<'' | '高' | '中' | '低'>('');
  tagFilter = $state<string | null>(null);

  // Overlays
  paletteOpen = $state(false);
  focusPopoverOpen = $state(false);
  taskDrawer = $state<{ mode: 'new'; presetDate?: string | null; presetProjectId?: string | null } | { mode: 'edit'; id: number } | null>(null);
  habitDrawer = $state<{ mode: 'new' } | { mode: 'edit'; id: number } | null>(null);
  contextMenu = $state<ContextMenuState | null>(null);
  toast = $state<ToastMessage | null>(null);
  focusCompletedBanner = $state<FocusCompletedEvent | null>(null);

  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private toastSeq = 0;

  get todayDate(): Date {
    return parseDateStr(this.todayKey) ?? todayDate();
  }

  syncToday = () => {
    const nowKey = todayStr();
    if (nowKey !== this.todayKey) {
      this.todayKey = nowKey;
      if (this.loaded) {
        this.refresh().catch(() => {});
      }
    }
  };

  // Derived shortcuts
  get data(): StoreData | null {
    return this.payload?.data ?? null;
  }

  get prefs(): Prefs | null {
    return this.payload?.data.prefs ?? null;
  }

  get tasks(): Task[] {
    return this.payload?.data.tasks ?? [];
  }

  get habits(): Habit[] {
    return this.payload?.data.habits ?? [];
  }

  get projects(): Project[] {
    return this.payload?.data.projects ?? [];
  }

  get focus(): FocusSnapshot | null {
    return this.payload?.focus ?? null;
  }

  get allTags(): string[] {
    const set = new Set<string>();
    for (const t of this.tasks) {
      for (const tag of taskTags(t)) set.add(tag);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }

  async init() {
    if (typeof window !== 'undefined') {
      const mq = window.matchMedia('(max-width: 767px)');
      const syncMobile = () => {
        this.isMobile = isCapacitorNative() || mq.matches;
      };
      syncMobile();
      mq.addEventListener('change', syncMobile);

      // Keep reactive `todayKey` fresh across midnight / tray standby / phone lock
      this.syncToday();
      setInterval(this.syncToday, 30_000);
      window.addEventListener('focus', this.syncToday);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') this.syncToday();
      });
    }

    const state = await api.getState();
    this.applyFullState(state, true);
    this.loaded = true;

    await api.subscribeEvents({
      onFocusState: (snap) => {
        if (this.payload) {
          this.payload = { ...this.payload, focus: snap };
        }
      },
      onFocusCompleted: (ev) => {
        this.focusCompletedBanner = ev;
        if (this.prefs?.focus_sound) {
          playFocusChime();
        }
        this.refresh();
      },
      onStoreUpdated: () => {
        this.refresh();
      },
      onQuickNewTask: () => {
        this.page = 'list';
        this.taskDrawer = { mode: 'new', presetProjectId: this.selectedProjectId === 'inbox' ? null : this.selectedProjectId };
      },
    });
  }

  async refresh() {
    const state = await api.getState();
    this.applyFullState(state, false);
  }

  applyFullState(state: FullStatePayload, syncPage: boolean) {
    this.payload = state;
    if (syncPage) {
      const v = state.data.prefs.view as PageId;
      if (['checkin', 'records', 'list', 'board', 'calendar', 'settings'].includes(v)) {
        this.page = v;
      }
    }
    this.syncDomTheme(state.data.prefs);
  }

  syncDomTheme(prefs: Prefs) {
    const html = document.documentElement;
    let resolved: 'dark' | 'light' = 'dark';
    if (prefs.theme_mode === 'light') {
      resolved = 'light';
    } else if (prefs.theme_mode === 'system') {
      resolved = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    html.classList.toggle('light', resolved === 'light');
    html.classList.toggle('dark', resolved === 'dark');
    html.dataset.reduceMotion = prefs.reduce_motion ? 'true' : 'false';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', resolved === 'light' ? '#fafafb' : '#09090b');
    syncMobileStatusBar(resolved).catch(() => {});
  }

  showToast(text: string, undoable = false, tone: 'default' | 'error' | 'success' = 'default') {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toast = { id: ++this.toastSeq, text, undoable, tone };
    this.toastTimer = setTimeout(() => {
      this.toast = null;
    }, undoable ? 5500 : 3200);
  }

  private async runMutation(
    fn: () => Promise<{ state: FullStatePayload; toast: string | null; undoable: boolean }>,
    fallbackToast?: string
  ) {
    try {
      const res = await fn();
      this.applyFullState(res.state, false);
      const msg = res.toast ?? fallbackToast;
      if (msg) this.showToast(msg, res.undoable);
    } catch (e) {
      this.showToast(String(e instanceof Error ? e.message : e), false, 'error');
    }
  }

  async setPage(p: PageId) {
    this.page = p;
    this.contextMenu = null;
    await this.updatePrefs({ view: p });
  }

  async updatePrefs(patch: Partial<Prefs>) {
    try {
      const state = await api.updatePrefs(patch);
      this.applyFullState(state, false);
    } catch (e) {
      this.showToast(String(e instanceof Error ? e.message : e), false, 'error');
    }
  }

  async toggleTheme() {
    const cur = this.prefs?.theme_mode ?? 'dark';
    const next = cur === 'light' ? 'dark' : 'light';
    await this.updatePrefs({ theme_mode: next });
  }

  // ── Tasks ──
  createTask = (input: TaskInput) => this.runMutation(() => api.createTask(input));
  updateTask = (id: number, input: TaskInput) => this.runMutation(() => api.updateTask(id, input));
  toggleTask = (id: number) => this.runMutation(() => api.toggleTask(id));
  deleteTask = (id: number) => {
    if (this.taskDrawer?.mode === 'edit' && this.taskDrawer.id === id) this.taskDrawer = null;
    return this.runMutation(() => api.deleteTask(id));
  };
  reorderTask = (id: number, targetOrder: number) =>
    this.runMutation(() => api.reorderTask(id, targetOrder));
  restageTask = (id: number, stage: string) =>
    this.runMutation(() => api.restageTask(id, stage));
  rescheduleTask = (id: number, date: string | null) =>
    this.runMutation(() => api.rescheduleTask(id, date));
  clearCompletedTasks = () => this.runMutation(() => api.clearCompletedTasks());

  // ── Habits ──
  createHabit = (input: HabitInput) => this.runMutation(() => api.createHabit(input));
  updateHabit = (id: number, input: HabitInput) => this.runMutation(() => api.updateHabit(id, input));
  toggleHabitDay = (id: number, date: string) => this.runMutation(() => api.toggleHabitDay(id, date));
  stepHabitCount = (id: number, date: string, delta: number) =>
    this.runMutation(() => api.stepHabitCount(id, date, delta));
  setHabitNote = (id: number, date: string, note: string) =>
    this.runMutation(() => api.setHabitNote(id, date, note));
  toggleHabitSkip = (id: number, date: string) =>
    this.runMutation(() => api.toggleHabitSkip(id, date));
  archiveHabit = (id: number) => {
    if (this.habitDrawer?.mode === 'edit' && this.habitDrawer.id === id) this.habitDrawer = null;
    return this.runMutation(() => api.archiveHabit(id));
  };
  resumeHabit = (id: number) => this.runMutation(() => api.resumeHabit(id));
  deleteHabit = (id: number) => {
    if (this.habitDrawer?.mode === 'edit' && this.habitDrawer.id === id) this.habitDrawer = null;
    return this.runMutation(() => api.deleteHabit(id));
  };
  reorderHabits = (orderedIds: number[]) => this.runMutation(() => api.reorderHabits(orderedIds));
  importTaskToHabit = (taskId: number) => this.runMutation(() => api.importTaskToHabit(taskId));

  // ── Projects ──
  createProject = (name: string, color: string) =>
    this.runMutation(() => api.createProject(name, color), `已创建清单「${name}」`);
  updateProject = (id: string, name: string, color: string) =>
    this.runMutation(() => api.updateProject(id, name, color));
  deleteProject = (id: string) => {
    if (this.selectedProjectId === id) this.selectedProjectId = null;
    return this.runMutation(() => api.deleteProject(id));
  };

  // ── Undo / Redo ──
  undo = () => this.runMutation(() => api.undo());
  redo = () => this.runMutation(() => api.redo());

  // ── Focus ──
  async startFocus(
    mode: 'countdown' | 'stopwatch' | 'break',
    durationMins: number,
    target: { kind: 'free' | 'task' | 'habit'; id: number | null; title: string }
  ) {
    this.focusCompletedBanner = null;
    const snap = await api.focusStart(mode, durationMins, target.kind, target.id, target.title);
    if (this.payload) this.payload = { ...this.payload, focus: snap };
  }

  async pauseFocus() {
    const snap = await api.focusPause();
    if (this.payload) this.payload = { ...this.payload, focus: snap };
  }

  async resumeFocus() {
    const snap = await api.focusResume();
    if (this.payload) this.payload = { ...this.payload, focus: snap };
  }

  async cancelFocus() {
    this.focusCompletedBanner = null;
    const snap = await api.focusCancel();
    if (this.payload) this.payload = { ...this.payload, focus: snap };
  }

  async dismissFocusFinished() {
    this.focusCompletedBanner = null;
    const snap = await api.focusDismissFinished();
    if (this.payload) this.payload = { ...this.payload, focus: snap };
  }

  async completeFocusEarly() {
    const state = await api.focusCompleteEarly();
    this.applyFullState(state, false);
  }

  async setFocusTarget(target: { kind: 'free' | 'task' | 'habit'; id: number | null; title: string }) {
    const snap = await api.focusSetTarget(target.kind, target.id, target.title);
    if (this.payload) this.payload = { ...this.payload, focus: snap };
  }

  openContextMenu(e: MouseEvent, items: ContextMenuItem[], title?: string) {
    e.preventDefault();
    e.stopPropagation();
    const menuW = 200;
    const menuH = items.length * 32 + 16;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
    this.contextMenu = { x: Math.max(8, x), y: Math.max(8, y), title, items };
  }

  closeAllOverlays(): boolean {
    if (this.contextMenu) {
      this.contextMenu = null;
      return true;
    }
    if (this.paletteOpen) {
      this.paletteOpen = false;
      return true;
    }
    if (this.focusPopoverOpen) {
      this.focusPopoverOpen = false;
      return true;
    }
    if (this.taskDrawer) {
      this.taskDrawer = null;
      return true;
    }
    if (this.habitDrawer) {
      this.habitDrawer = null;
      return true;
    }
    return false;
  }

  openNewForCurrentPage() {
    if (this.page === 'checkin' || this.page === 'records') {
      this.habitDrawer = { mode: 'new' };
    } else {
      this.taskDrawer = {
        mode: 'new',
        presetProjectId:
          this.selectedProjectId && this.selectedProjectId !== 'inbox'
            ? this.selectedProjectId
            : null,
      };
    }
  }
}

export const app = new AppStore();
