/**
 * Unified backend bridge:
 * - On Windows Desktop (Tauri v2): invokes real Rust commands & OS tray/notification/filesystem backend.
 * - On Android Mobile (Capacitor) & Web Preview: runs full-parity `mobileEngine` with Capacitor native APIs.
 */
import type {
  FocusCompletedEvent,
  FocusSnapshot,
  FullStatePayload,
  HabitInput,
  ImportPreview,
  ImportSummary,
  MutationResult,
  Prefs,
  TaskInput,
} from './types';
import {
  isCapacitorNative,
  mobileEngine,
  sendTestMobileNotification,
  syncMobileStatusBar,
} from './mobile-engine';

export { isCapacitorNative, syncMobileStatusBar };

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export const api = {
  async getState(): Promise<FullStatePayload> {
    if (isTauri()) return tauriInvoke('get_state');
    await mobileEngine.init();
    return mobileEngine.getState();
  },

  async getInstallMode(): Promise<'portable' | 'installed'> {
    if (!isTauri()) return 'portable';
    try {
      const mode = await tauriInvoke<string>('get_install_mode');
      return mode === 'installed' ? 'installed' : 'portable';
    } catch {
      return 'portable';
    }
  },

  async createTask(input: TaskInput): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('create_task', { input });
    return mobileEngine.createTask(input);
  },

  async updateTask(id: number, input: TaskInput): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('update_task', { id, input });
    return mobileEngine.updateTask(id, input);
  },

  async toggleTask(id: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('toggle_task', { id });
    return mobileEngine.toggleTask(id);
  },

  async deleteTask(id: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('delete_task', { id });
    return mobileEngine.deleteTask(id);
  },

  async reorderTask(id: number, targetOrder: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('reorder_task', { id, targetOrder });
    return mobileEngine.reorderTask(id, targetOrder);
  },

  async restageTask(id: number, stage: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('restage_task', { id, stage });
    return mobileEngine.restageTask(id, stage);
  },

  async rescheduleTask(id: number, date: string | null): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('reschedule_task', { id, date });
    return mobileEngine.rescheduleTask(id, date);
  },

  async clearCompletedTasks(): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('clear_completed_tasks');
    return mobileEngine.clearCompletedTasks();
  },

  async createHabit(input: HabitInput): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('create_habit', { input });
    return mobileEngine.createHabit(input);
  },

  async updateHabit(id: number, input: HabitInput): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('update_habit', { id, input });
    return mobileEngine.updateHabit(id, input);
  },

  async toggleHabitDay(id: number, date: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('toggle_habit_day', { id, date });
    return mobileEngine.toggleHabitDay(id, date);
  },

  async stepHabitCount(id: number, date: string, delta: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('step_habit_count', { id, date, delta });
    return mobileEngine.stepHabitCount(id, date, delta);
  },

  async setHabitNote(id: number, date: string, note: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('set_habit_note', { id, date, note });
    return mobileEngine.setHabitNote(id, date, note);
  },

  async toggleHabitSkip(id: number, date: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('toggle_habit_skip', { id, date });
    return mobileEngine.toggleHabitSkip(id, date);
  },

  async archiveHabit(id: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('archive_habit', { id });
    return mobileEngine.archiveHabit(id);
  },

  async resumeHabit(id: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('resume_habit', { id });
    return mobileEngine.resumeHabit(id);
  },

  async deleteHabit(id: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('delete_habit', { id });
    return mobileEngine.deleteHabit(id);
  },

  async reorderHabits(orderedIds: number[]): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('reorder_habits', { orderedIds });
    return mobileEngine.reorderHabits(orderedIds);
  },

  async importTaskToHabit(taskId: number): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('import_task_to_habit', { taskId });
    return mobileEngine.importTaskToHabit(taskId);
  },

  async createProject(name: string, color: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('create_project', { name, color });
    return mobileEngine.createProject(name, color);
  },

  async updateProject(id: string, name: string, color: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('update_project', { id, name, color });
    return mobileEngine.updateProject(id, name, color);
  },

  async deleteProject(id: string): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('delete_project', { id });
    return mobileEngine.deleteProject(id);
  },

  async undo(): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('undo');
    return mobileEngine.undo();
  },

  async redo(): Promise<MutationResult> {
    if (isTauri()) return tauriInvoke('redo');
    return mobileEngine.redo();
  },

  async focusStart(
    mode: string,
    durationMins: number,
    targetKind: string,
    targetId: number | null,
    targetTitle: string
  ): Promise<FocusSnapshot> {
    if (isTauri()) {
      return tauriInvoke('focus_start', { mode, durationMins, targetKind, targetId, targetTitle });
    }
    return mobileEngine.focusStart(mode, durationMins, targetKind, targetId, targetTitle);
  },

  async focusPause(): Promise<FocusSnapshot> {
    if (isTauri()) return tauriInvoke('focus_pause');
    return mobileEngine.focusPause();
  },

  async focusResume(): Promise<FocusSnapshot> {
    if (isTauri()) return tauriInvoke('focus_resume');
    return mobileEngine.focusResume();
  },

  async focusCancel(): Promise<FocusSnapshot> {
    if (isTauri()) return tauriInvoke('focus_cancel');
    return mobileEngine.focusCancel();
  },

  async focusDismissFinished(): Promise<FocusSnapshot> {
    if (isTauri()) return tauriInvoke('focus_dismiss_finished');
    return mobileEngine.focusDismissFinished();
  },

  async focusCompleteEarly(): Promise<FullStatePayload> {
    if (isTauri()) return tauriInvoke('focus_complete_early');
    return mobileEngine.focusCompleteEarly();
  },

  async focusSetTarget(
    targetKind: string,
    targetId: number | null,
    targetTitle: string
  ): Promise<FocusSnapshot> {
    if (isTauri()) {
      return tauriInvoke('focus_set_target', { targetKind, targetId, targetTitle });
    }
    return mobileEngine.focusSetTarget(targetKind, targetId, targetTitle);
  },

  async updatePrefs(patch: Partial<Prefs>): Promise<FullStatePayload> {
    if (isTauri()) return tauriInvoke('update_prefs', { patch });
    return mobileEngine.updatePrefs(patch);
  },

  async pickAndPreviewImportJson(): Promise<ImportPreview | null> {
    if (isTauri()) {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({
        multiple: false,
        title: '选择要导入的 JSON 备份',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (typeof selected !== 'string') return null;
      return tauriInvoke('preview_import_json', { path: selected });
    }
    return mobileEngine.pickAndPreviewJsonFile();
  },

  async importJson(path: string, mode: 'merge' | 'replace'): Promise<[MutationResult, ImportSummary]> {
    if (isTauri()) return tauriInvoke('import_json', { path, mode });
    return mobileEngine.importPendingJson(mode);
  },

  async exportData(kind: 'json' | 'md_daily' | 'md_weekly' | 'csv', destPath?: string | null): Promise<string> {
    if (isTauri()) return tauriInvoke('export_data', { kind, destPath: destPath ?? null });
    return mobileEngine.exportData(kind);
  },

  async openFolder(which: 'data' | 'exports'): Promise<void> {
    if (isTauri()) return tauriInvoke('open_folder', { which });
  },

  async testNotification(): Promise<void> {
    if (isTauri()) return tauriInvoke('test_notification');
    return sendTestMobileNotification();
  },

  async dismissLoadBanner(): Promise<FullStatePayload> {
    if (isTauri()) return tauriInvoke('dismiss_load_banner');
    return mobileEngine.dismissLoadBanner();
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
      return mobileEngine.subscribe(handlers);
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
