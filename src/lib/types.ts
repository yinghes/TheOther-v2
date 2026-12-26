export type PageId = 'checkin' | 'records' | 'list' | 'board' | 'calendar' | 'settings';

export type FieldKind =
  | 'text'
  | 'longtext'
  | 'number'
  | 'date'
  | 'select'
  | 'multiselect'
  | 'checkbox'
  | 'rating'
  | 'progress'
  | 'formula';

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  options: string[];
  default: unknown;
  source: string;
  show_in_list: boolean;
  expr: string;
  hint: string;
}

export interface Project {
  id: string;
  name: string;
  color: string;
  order: number;
  updated?: number;
}

export interface SubTask {
  text: string;
  done: boolean;
}

export type RepeatRule = 'daily' | 'weekdays' | 'weekly' | 'monthly';

export type RepeatExtra =
  | { kind: 'yearly' }
  | { kind: 'every_n_days'; days: number }
  | { kind: 'custom_weekdays'; days: number[] };

export interface Task {
  id: number;
  uid?: string;
  title: string;
  notes: string;
  done: boolean;
  created: number;
  updated: number;
  completed: number | null;
  order: number;
  fields: Record<string, unknown>;
  subtasks: SubTask[];
  repeat: RepeatRule | null;
  repeat_extra?: RepeatExtra | null;
  repeat_anchor_day?: number | null;
  due_time?: string | null;
  project_id?: string | null;
  focus_mins: number;
  reminded_date?: string | null;
}

export interface Habit {
  id: number;
  uid?: string;
  name: string;
  marks: string[];
  created: number;
  updated?: number;
  archived: boolean;
  ended: string | null;
  order: number;
  weekly: number;
  daily_target: number;
  counts: Record<string, number>;
  notes: Record<string, string>;
  focus_mins: Record<string, number>;
  schedule_days?: number[];
  skips?: string[];
}

export interface FocusSession {
  id: string;
  started_at: number;
  ended_at: number;
  duration_mins: number;
  mode: 'countdown' | 'stopwatch' | 'break' | string;
  target_kind: 'habit' | 'task' | 'free' | string;
  target_id: number | null;
  target_uid?: string | null;
  target_title: string;
}

export interface Prefs {
  view: PageId | string;
  show_done: boolean;
  group_by_date: boolean;
  rail_labels: boolean;
  calendar_month: string;
  filter: string;
  flat: boolean;
  cal_week_view: boolean;
  cal_show_habits: boolean;
  reduce_motion: boolean;
  close_to_tray: boolean;
  reminder_enabled: boolean;
  reminder_hour: number;
  reminder_min: number;
  theme_mode: 'dark' | 'light' | 'system' | string;
  launch_at_startup: boolean;
  hotkey: string;
  focus_default_mins: number;
  focus_sound: boolean;
  task_reminders_enabled: boolean;
  sort_by: 'manual' | 'due' | 'priority' | 'created' | string;
  sidebar_collapsed: boolean;
  window_width?: number | null;
  window_height?: number | null;
  window_x?: number | null;
  window_y?: number | null;
  window_maximized: boolean;
}

export interface StoreData {
  schema: number;
  theme: string;
  next_id: number;
  tasks: Task[];
  fields: FieldDef[];
  disabled: string[];
  habits: Habit[];
  next_habit_id: number;
  prefs: Prefs;
  projects: Project[];
  focus_sessions: FocusSession[];
  tombstones?: Record<string, number>;
  archived_focus_mins?: number;
}

export type LoadState =
  | { kind: 'fresh' }
  | { kind: 'loaded' }
  | { kind: 'restored'; from_bak: string; backup: string | null; detail: string }
  | { kind: 'newer'; found: number; supported: number }
  | { kind: 'corrupt'; backup: string | null; detail: string };

export interface HistoryStatus {
  can_undo: boolean;
  can_redo: boolean;
  undo_label: string | null;
  redo_label: string | null;
}

export interface FocusTarget {
  kind: 'free' | 'task' | 'habit' | string;
  id: number | null;
  title: string;
}

export interface FocusSnapshot {
  phase: 'idle' | 'running' | 'paused' | 'finished';
  mode: 'countdown' | 'stopwatch' | 'break';
  total_secs: number;
  elapsed_secs: number;
  remaining_secs: number;
  target: FocusTarget;
  last_completed_mins: number;
}

export interface FocusCompletedEvent {
  session: FocusSession;
  auto_checked_habit: boolean;
}

export interface PathsInfo {
  data_dir: string;
  exports_dir: string;
  store_file: string;
}

export interface FullStatePayload {
  data: StoreData;
  load_state: LoadState;
  last_error: string | null;
  history: HistoryStatus;
  focus: FocusSnapshot;
  paths: PathsInfo;
  hotkey_active: boolean;
  autostart_enabled: boolean;
}

export interface MutationResult {
  state: FullStatePayload;
  toast: string | null;
  undoable: boolean;
}

export interface TaskInput {
  title: string;
  notes?: string;
  start?: string | null;
  due?: string | null;
  due_time?: string | null;
  priority?: string | null;
  tags?: string[];
  project_id?: string | null;
  repeat?: RepeatRule | null;
  repeat_extra?: RepeatExtra | null;
  subtasks?: SubTask[];
  extra_fields?: Record<string, unknown>;
}

export interface HabitInput {
  name: string;
  weekly?: number;
  daily_target?: number;
  schedule_days?: number[];
}

export interface ImportPreview {
  path: string;
  task_count: number;
  habit_count: number;
  project_count: number;
  focus_count: number;
  schema: number;
}

export interface ImportSummary {
  added_tasks: number;
  added_habits: number;
  merged_habits: number;
  added_projects: number;
  added_sessions: number;
}

export interface ContextMenuItem {
  label: string;
  shortcut?: string;
  danger?: boolean;
  divider?: boolean;
  disabled?: boolean;
  active?: boolean;
  onClick?: () => void;
}
