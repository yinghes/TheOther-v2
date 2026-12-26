mod focus;
mod history;
mod io_export;
mod model;
mod updater;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use chrono::Days;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, Theme, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

use focus::{BackgroundEngine, FocusMode, FocusSnapshot, FocusTarget};
use history::{History, HistoryStatus, Snapshot};
use io_export::{ImportPreview, ImportSummary};
use model::{
    app_dir, exports_dir, now_ms, parse_date, parse_hhmm, today, Data, Habit, LoadState, Project,
    RepeatExtra, RepeatRule, Store, SubTask, Task,
};
use updater::{UpdateInstallOutcome, UpdaterState};

struct AppState {
    store: Arc<Mutex<Store>>,
    history: Mutex<History>,
    focus: Arc<BackgroundEngine>,
    hotkey_active: Mutex<bool>,
}

#[derive(Clone, Serialize)]
struct PathsInfo {
    data_dir: String,
    exports_dir: String,
    store_file: String,
}

#[derive(Clone, Serialize)]
struct FullStatePayload {
    data: Data,
    load_state: LoadState,
    last_error: Option<String>,
    history: HistoryStatus,
    focus: FocusSnapshot,
    paths: PathsInfo,
    hotkey_active: bool,
    autostart_enabled: bool,
}

#[derive(Clone, Serialize)]
struct MutationResult {
    state: FullStatePayload,
    toast: Option<String>,
    undoable: bool,
}

fn build_payload(app: &AppHandle, st: &AppState) -> FullStatePayload {
    let store = st.store.lock().unwrap();
    let hist = st.history.lock().unwrap().status();
    let focus = st.focus.snapshot();
    let hotkey_active = *st.hotkey_active.lock().unwrap();
    let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);
    FullStatePayload {
        data: store.data.clone(),
        load_state: store.load_state.clone(),
        last_error: store.last_error.clone(),
        history: hist,
        focus,
        paths: PathsInfo {
            data_dir: app_dir().display().to_string(),
            exports_dir: exports_dir().display().to_string(),
            store_file: store.path.display().to_string(),
        },
        hotkey_active,
        autostart_enabled,
    }
}

fn mutate<F>(
    app: &AppHandle,
    st: &AppState,
    label: impl Into<String>,
    toast: Option<String>,
    f: F,
) -> Result<MutationResult, String>
where
    F: FnOnce(&mut Store) -> Result<(), String>,
{
    let label_str = label.into();
    {
        let mut store = st.store.lock().unwrap();
        if store.blocked {
            // Allow first explicit user action to unblock corrupt-fresh start
            if matches!(store.load_state, LoadState::Newer { .. }) {
                return Err("当前存档版本较新，处于只读保护模式".into());
            }
            store.blocked = false;
        }
        let before = Snapshot::from_data(&store.data);
        if let Err(e) = f(&mut store) {
            before.apply_to(&mut store.data);
            return Err(e);
        }
        if let Err(e) = store.save() {
            before.apply_to(&mut store.data);
            store.last_error = Some(e.clone());
            return Err(format!("保存数据失败：{}", e));
        }
        st.history.lock().unwrap().push(label_str, before);
    }
    Ok(MutationResult {
        state: build_payload(app, st),
        toast,
        undoable: true,
    })
}

fn show_and_focus_main(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(true);
        let minimized = win.is_minimized().unwrap_or(false);
        if visible && !minimized {
            let _ = win.hide();
        } else {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

fn register_global_hotkey(app: &AppHandle, hotkey: &str) -> bool {
    let _ = app.global_shortcut().unregister_all();
    let trimmed = hotkey.trim();
    if trimmed.is_empty() {
        return false;
    }
    let handle = app.clone();
    app.global_shortcut()
        .on_shortcut(trimmed, move |_app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                toggle_main_window(&handle);
            }
        })
        .is_ok()
}

fn sync_window_theme(app: &AppHandle, theme_mode: &str) {
    if let Some(win) = app.get_webview_window("main") {
        let target = match theme_mode {
            "light" => Some(Theme::Light),
            "dark" => Some(Theme::Dark),
            _ => None, // follow OS
        };
        let _ = win.set_theme(target);
    }
}

// ───────────────────────────── Commands ─────────────────────────────

#[tauri::command]
fn get_state(app: AppHandle, st: State<'_, AppState>) -> FullStatePayload {
    build_payload(&app, &st)
}

#[derive(Deserialize)]
struct TaskInput {
    title: String,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    start: Option<String>,
    #[serde(default)]
    due: Option<String>,
    #[serde(default)]
    due_time: Option<String>,
    #[serde(default)]
    priority: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    repeat: Option<RepeatRule>,
    #[serde(default)]
    repeat_extra: Option<RepeatExtra>,
    #[serde(default)]
    subtasks: Vec<SubTask>,
    #[serde(default)]
    extra_fields: Option<serde_json::Map<String, Value>>,
}

#[tauri::command]
fn create_task(
    app: AppHandle,
    st: State<'_, AppState>,
    input: TaskInput,
) -> Result<MutationResult, String> {
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err("任务标题不能为空".into());
    }
    mutate(&app, &st, format!("新建任务「{}」", title), None, |store| {
        let id = store.alloc_task_id();
        let order = store.next_task_order();
        let mut t = Task::new(id, &title, order);
        t.notes = input.notes;
        t.project_id = input.project_id.filter(|s| !s.is_empty());
        t.repeat = input.repeat;
        t.repeat_extra = input.repeat_extra;
        t.subtasks = input
            .subtasks
            .into_iter()
            .filter(|s| !s.text.trim().is_empty())
            .collect();
        t.due_time = input
            .due_time
            .as_deref()
            .filter(|s| parse_hhmm(s).is_some())
            .map(|s| s.trim().to_string());

        let s_date = input.start.as_deref().and_then(parse_date);
        let d_date = input.due.as_deref().and_then(parse_date);
        match (s_date, d_date) {
            (Some(a), Some(b)) => t.set_span(Some((a, b))),
            (Some(a), None) => t.set_span(Some((a, a))),
            (None, Some(b)) => t.set_span(Some((b, b))),
            (None, None) => t.set_span(None),
        }

        if let Some(p) = input.priority.filter(|s| !s.is_empty()) {
            t.fields.insert("priority".into(), Value::String(p));
        }
        let clean_tags: Vec<Value> = input
            .tags
            .into_iter()
            .map(|x| x.trim().to_string())
            .filter(|x| !x.is_empty())
            .map(Value::String)
            .collect();
        if !clean_tags.is_empty() {
            t.fields.insert("tags".into(), Value::Array(clean_tags));
        }
        if let Some(extra) = input.extra_fields {
            for (k, v) in extra {
                if !matches!(k.as_str(), "start" | "due" | "priority" | "tags") {
                    t.fields.insert(k, v);
                }
            }
        }
        store.data.tasks.push(t);
        Ok(())
    })
}

#[tauri::command]
fn update_task(
    app: AppHandle,
    st: State<'_, AppState>,
    id: u64,
    input: TaskInput,
) -> Result<MutationResult, String> {
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err("任务标题不能为空".into());
    }
    mutate(&app, &st, format!("编辑任务「{}」", title), None, |store| {
        let t = store
            .data
            .tasks
            .iter_mut()
            .find(|x| x.id == id)
            .ok_or_else(|| "任务不存在".to_string())?;
        t.title = title;
        t.notes = input.notes;
        t.updated = now_ms();
        t.project_id = input.project_id.filter(|s| !s.is_empty());
        t.repeat = input.repeat;
        t.repeat_extra = input.repeat_extra;
        t.subtasks = input
            .subtasks
            .into_iter()
            .filter(|s| !s.text.trim().is_empty())
            .collect();
        t.due_time = input
            .due_time
            .as_deref()
            .filter(|s| parse_hhmm(s).is_some())
            .map(|s| s.trim().to_string());
        t.reminded_date = None;

        let s_date = input.start.as_deref().and_then(parse_date);
        let d_date = input.due.as_deref().and_then(parse_date);
        match (s_date, d_date) {
            (Some(a), Some(b)) => t.set_span(Some((a, b))),
            (Some(a), None) => t.set_span(Some((a, a))),
            (None, Some(b)) => t.set_span(Some((b, b))),
            (None, None) => t.set_span(None),
        }

        match input.priority.filter(|s| !s.is_empty()) {
            Some(p) => {
                t.fields.insert("priority".into(), Value::String(p));
            }
            None => {
                t.fields.remove("priority");
            }
        }
        let clean_tags: Vec<Value> = input
            .tags
            .into_iter()
            .map(|x| x.trim().to_string())
            .filter(|x| !x.is_empty())
            .map(Value::String)
            .collect();
        if clean_tags.is_empty() {
            t.fields.remove("tags");
        } else {
            t.fields.insert("tags".into(), Value::Array(clean_tags));
        }
        if let Some(extra) = input.extra_fields {
            for (k, v) in extra {
                if !matches!(k.as_str(), "start" | "due" | "priority" | "tags") {
                    if v.is_null() {
                        t.fields.remove(&k);
                    } else {
                        t.fields.insert(k, v);
                    }
                }
            }
        }
        Ok(())
    })
}

#[tauri::command]
fn toggle_task(app: AppHandle, st: State<'_, AppState>, id: u64) -> Result<MutationResult, String> {
    let (was_done, title, will_repeat) = {
        let store = st.store.lock().unwrap();
        let t = store
            .data
            .tasks
            .iter()
            .find(|x| x.id == id)
            .ok_or_else(|| "任务不存在".to_string())?;
        (t.done, t.title.clone(), !t.done && t.has_repeat())
    };
    let toast = if was_done {
        Some(format!("已重新打开「{}」", title))
    } else if will_repeat {
        Some(format!("已完成「{}」，已生成下一期", title))
    } else {
        Some(format!("已完成「{}」", title))
    };

    mutate(&app, &st, format!("切换任务「{}」", title), toast, |store| {
        let idx = store
            .data
            .tasks
            .iter()
            .position(|x| x.id == id)
            .ok_or_else(|| "任务不存在".to_string())?;
        let should_spawn = {
            let t = &mut store.data.tasks[idx];
            t.done = !t.done;
            t.updated = now_ms();
            if t.done {
                t.completed = Some(t.updated);
                t.has_repeat()
            } else {
                t.completed = None;
                false
            }
        };
        if should_spawn {
            let next_id = store.alloc_task_id();
            let next_order = store.next_task_order();
            if let Some(next_task) =
                store.data.tasks[idx].spawn_next_occurrence(next_id, next_order)
            {
                store.data.tasks.push(next_task);
            }
        }
        Ok(())
    })
}

#[tauri::command]
fn delete_task(app: AppHandle, st: State<'_, AppState>, id: u64) -> Result<MutationResult, String> {
    let title = {
        let store = st.store.lock().unwrap();
        store
            .data
            .tasks
            .iter()
            .find(|x| x.id == id)
            .map(|t| t.title.clone())
            .ok_or_else(|| "任务不存在".to_string())?
    };
    mutate(
        &app,
        &st,
        format!("删除任务「{}」", title),
        Some(format!("已删除「{}」", title)),
        |store| {
            if let Some(uid) = store
                .data
                .tasks
                .iter()
                .find(|t| t.id == id)
                .map(|t| t.uid.clone())
                .filter(|u| !u.trim().is_empty())
            {
                store.data.tombstones.insert(uid, now_ms());
            }
            store.data.tasks.retain(|t| t.id != id);
            Ok(())
        },
    )
}

#[tauri::command]
fn reorder_task(
    app: AppHandle,
    st: State<'_, AppState>,
    id: u64,
    target_order: f64,
) -> Result<MutationResult, String> {
    mutate(&app, &st, "调整任务排序", None, |store| {
        store.reorder_task(id, target_order);
        Ok(())
    })
}

#[tauri::command]
fn restage_task(
    app: AppHandle,
    st: State<'_, AppState>,
    id: u64,
    stage: String,
) -> Result<MutationResult, String> {
    let t_day = today();
    let (label, new_date) = match stage.as_str() {
        "today" => ("移至今天", Some(t_day)),
        "tomorrow" => ("移至明天", Some(t_day + Days::new(1))),
        "later" => ("移至之后", Some(t_day + Days::new(3))),
        "unscheduled" => ("移至待安排", None),
        _ => return Err("无效的目标阶段".into()),
    };
    mutate(&app, &st, label, Some(format!("已{}", label)), |store| {
        let t = store
            .data
            .tasks
            .iter_mut()
            .find(|x| x.id == id)
            .ok_or_else(|| "任务不存在".to_string())?;
        let span_days = t
            .span()
            .map(|(s, e)| (e - s).num_days().max(0))
            .unwrap_or(0);
        match new_date {
            Some(d) => t.set_span(Some((d, d + Days::new(span_days as u64)))),
            None => t.set_span(None),
        }
        t.updated = now_ms();
        Ok(())
    })
}

#[tauri::command]
fn reschedule_task(
    app: AppHandle,
    st: State<'_, AppState>,
    id: u64,
    date: Option<String>,
) -> Result<MutationResult, String> {
    let parsed = match date.as_deref() {
        Some(s) if !s.trim().is_empty() => {
            Some(parse_date(s).ok_or_else(|| "无效日期格式".to_string())?)
        }
        _ => None,
    };
    mutate(&app, &st, "调整任务日期", None, |store| {
        let t = store
            .data
            .tasks
            .iter_mut()
            .find(|x| x.id == id)
            .ok_or_else(|| "任务不存在".to_string())?;
        let span_days = t
            .span()
            .map(|(s, e)| (e - s).num_days().max(0))
            .unwrap_or(0);
        match parsed {
            Some(d) => t.set_span(Some((d, d + Days::new(span_days as u64)))),
            None => t.set_span(None),
        }
        t.updated = now_ms();
        Ok(())
    })
}

#[tauri::command]
fn clear_completed_tasks(
    app: AppHandle,
    st: State<'_, AppState>,
) -> Result<MutationResult, String> {
    let count = st
        .store
        .lock()
        .unwrap()
        .data
        .tasks
        .iter()
        .filter(|t| t.done)
        .count();
    if count == 0 {
        return Err("没有已完成的任务".into());
    }
    mutate(
        &app,
        &st,
        format!("清除 {} 条已完成任务", count),
        Some(format!("已清除 {} 条已完成任务", count)),
        |store| {
            let now = now_ms();
            let deleted_uids: Vec<String> = store
                .data
                .tasks
                .iter()
                .filter(|t| t.done && !t.uid.trim().is_empty())
                .map(|t| t.uid.clone())
                .collect();
            for uid in deleted_uids {
                store.data.tombstones.insert(uid, now);
            }
            store.data.tasks.retain(|t| !t.done);
            Ok(())
        },
    )
}

// ───────────────────────────── Habits ─────────────────────────────

#[derive(Deserialize)]
struct HabitInput {
    name: String,
    #[serde(default)]
    weekly: u8,
    #[serde(default = "default_one")]
    daily_target: u16,
    #[serde(default)]
    schedule_days: Vec<u8>,
}

fn default_one() -> u16 {
    1
}

#[tauri::command]
fn create_habit(
    app: AppHandle,
    st: State<'_, AppState>,
    input: HabitInput,
) -> Result<MutationResult, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("习惯名称不能为空".into());
    }
    mutate(&app, &st, format!("新建习惯「{}」", name), None, |store| {
        let id = store.alloc_habit_id();
        let order = store.next_habit_order();
        let mut h = Habit::new(id, &name, order);
        h.weekly = input.weekly.min(7);
        h.daily_target = input.daily_target.clamp(1, 99);
        let mut days: Vec<u8> = input
            .schedule_days
            .into_iter()
            .filter(|d| *d >= 1 && *d <= 7)
            .collect();
        days.sort();
        days.dedup();
        h.schedule_days = days;
        store.data.habits.push(h);
        Ok(())
    })
}

#[tauri::command]
fn update_habit(
    app: AppHandle,
    st: State<'_, AppState>,
    id: u64,
    input: HabitInput,
) -> Result<MutationResult, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("习惯名称不能为空".into());
    }
    mutate(&app, &st, format!("编辑习惯「{}」", name), None, |store| {
        let h = store
            .data
            .habits
            .iter_mut()
            .find(|x| x.id == id)
            .ok_or_else(|| "习惯不存在".to_string())?;
        h.name = name;
        h.weekly = input.weekly.min(7);
        if h.daily_target != input.daily_target.clamp(1, 99) {
            h.set_daily_target(input.daily_target);
        }
        let mut days: Vec<u8> = input
            .schedule_days
            .into_iter()
            .filter(|d| *d >= 1 && *d <= 7)
            .collect();
        days.sort();
        days.dedup();
        h.schedule_days = days;
        h.updated = now_ms();
        Ok(())
    })
}

#[tauri::command]
fn toggle_habit_day(
    app: AppHandle,
    st: State<'_, AppState>,
    id: u64,
    date: String,
) -> Result<MutationResult, String> {
    let d = parse_date(&date).ok_or_else(|| "无效日期".to_string())?;
    let name = {
        let store = st.store.lock().unwrap();
        store
            .data
            .habits
            .iter()
            .find(|h| h.id == id)
            .map(|h| h.name.clone())
            .ok_or_else(|| "习惯不存在".to_string())?
    };
    mutate(&app, &st, format!("打卡「{}」", name), None, |store| {
        let h = store
            .data
            .habits
            .iter_mut()
            .find(|x| x.id == id)
            .ok_or_else(|| "习惯不存在".to_string())?;
        h.toggle_day(d);
        Ok(())
    })
}

#[tauri::command]
fn step_habit_count(
    app: AppHandle,
    st: State<'_, AppState>,
    id: u64,
    date: String,
    delta: i32,
) -> Result<MutationResult, String> {
    let d = parse_date(&date).ok_or_else(|| "无效日期".to_string())?;
    mutate(&app, &st, "调整打卡次数", None, |store| {
        let h = store
            .data
            .habits
            .iter_mut()
            .find(|x| x.id == id)
            .ok_or_else(|| "习惯不存在".to_string())?;
        h.step_count(d, delta);
        Ok(())
    })
}

#[tauri::command]
fn set_habit_note(
    app: AppHandle,
    st: State<'_, AppState>,
    id: u64,
    date: String,
    note: String,
) -> Result<MutationResult, String> {
    let d = parse_date(&date).ok_or_else(|| "无效日期".to_string())?;
    mutate(&app, &st, "更新打卡备注", None, |store| {
        let h = store
            .data
            .habits
            .iter_mut()
            .find(|x| x.id == id)
            .ok_or_else(|| "习惯不存在".to_string())?;
        h.set_note(d, note);
        Ok(())
    })
}

#[tauri::command]
fn toggle_habit_skip(
    app: AppHandle,
    st: State<'_, AppState>,
    id: u64,
    date: String,
) -> Result<MutationResult, String> {
    let d = parse_date(&date).ok_or_else(|| "无效日期".to_string())?;
    mutate(&app, &st, "切换休息日", Some("已更新休息日标记".into()), |store| {
        let h = store
            .data
            .habits
            .iter_mut()
            .find(|x| x.id == id)
            .ok_or_else(|| "习惯不存在".to_string())?;
        h.toggle_skip(d);
        Ok(())
    })
}

#[tauri::command]
fn archive_habit(app: AppHandle, st: State<'_, AppState>, id: u64) -> Result<MutationResult, String> {
    let name = {
        let store = st.store.lock().unwrap();
        store
            .data
            .habits
            .iter()
            .find(|h| h.id == id)
            .map(|h| h.name.clone())
            .ok_or_else(|| "习惯不存在".to_string())?
    };
    mutate(
        &app,
        &st,
        format!("结束习惯「{}」", name),
        Some(format!("已结束「{}」，历史记录保留在记录页", name)),
        |store| {
            let h = store
                .data
                .habits
                .iter_mut()
                .find(|x| x.id == id)
                .ok_or_else(|| "习惯不存在".to_string())?;
            h.end(today());
            Ok(())
        },
    )
}

#[tauri::command]
fn resume_habit(app: AppHandle, st: State<'_, AppState>, id: u64) -> Result<MutationResult, String> {
    let name = {
        let store = st.store.lock().unwrap();
        store
            .data
            .habits
            .iter()
            .find(|h| h.id == id)
            .map(|h| h.name.clone())
            .ok_or_else(|| "习惯不存在".to_string())?
    };
    mutate(
        &app,
        &st,
        format!("恢复习惯「{}」", name),
        Some(format!("已恢复「{}」至今日打卡", name)),
        |store| {
            let h = store
                .data
                .habits
                .iter_mut()
                .find(|x| x.id == id)
                .ok_or_else(|| "习惯不存在".to_string())?;
            h.resume();
            Ok(())
        },
    )
}

#[tauri::command]
fn delete_habit(app: AppHandle, st: State<'_, AppState>, id: u64) -> Result<MutationResult, String> {
    let name = {
        let store = st.store.lock().unwrap();
        store
            .data
            .habits
            .iter()
            .find(|h| h.id == id)
            .map(|h| h.name.clone())
            .ok_or_else(|| "习惯不存在".to_string())?
    };
    mutate(
        &app,
        &st,
        format!("删除习惯「{}」", name),
        Some(format!("已删除习惯「{}」", name)),
        |store| {
            if let Some(uid) = store
                .data
                .habits
                .iter()
                .find(|h| h.id == id)
                .map(|h| h.uid.clone())
                .filter(|u| !u.trim().is_empty())
            {
                store.data.tombstones.insert(uid, now_ms());
            }
            store.data.habits.retain(|h| h.id != id);
            Ok(())
        },
    )
}

#[tauri::command]
fn reorder_habits(
    app: AppHandle,
    st: State<'_, AppState>,
    ordered_ids: Vec<u64>,
) -> Result<MutationResult, String> {
    mutate(&app, &st, "调整习惯排序", None, |store| {
        store.reorder_habits(&ordered_ids);
        Ok(())
    })
}

#[tauri::command]
fn import_task_to_habit(
    app: AppHandle,
    st: State<'_, AppState>,
    task_id: u64,
) -> Result<MutationResult, String> {
    let title = {
        let store = st.store.lock().unwrap();
        store
            .data
            .tasks
            .iter()
            .find(|t| t.id == task_id)
            .map(|t| t.title.clone())
            .ok_or_else(|| "任务不存在".to_string())?
    };
    mutate(
        &app,
        &st,
        format!("将任务「{}」转为习惯", title),
        Some(format!("已将「{}」移入习惯打卡", title)),
        |store| {
            if let Some(uid) = store
                .data
                .tasks
                .iter()
                .find(|t| t.id == task_id)
                .map(|t| t.uid.clone())
                .filter(|u| !u.trim().is_empty())
            {
                store.data.tombstones.insert(uid, now_ms());
            }
            store.data.tasks.retain(|t| t.id != task_id);
            let hid = store.alloc_habit_id();
            let order = store.next_habit_order();
            store.data.habits.push(Habit::new(hid, &title, order));
            Ok(())
        },
    )
}

// ───────────────────────────── Projects ─────────────────────────────

#[tauri::command]
fn create_project(
    app: AppHandle,
    st: State<'_, AppState>,
    name: String,
    color: String,
) -> Result<MutationResult, String> {
    let clean = name.trim().to_string();
    if clean.is_empty() {
        return Err("清单名称不能为空".into());
    }
    mutate(&app, &st, format!("新建清单「{}」", clean), None, |store| {
        let order = store
            .data
            .projects
            .iter()
            .map(|p| p.order)
            .fold(0.0_f64, f64::max)
            + 1.0;
        store.data.projects.push(Project {
            id: format!("proj-{}", &Uuid::new_v4().to_string()[..8]),
            name: clean,
            color: if color.trim().is_empty() {
                "#7C6FF7".into()
            } else {
                color
            },
            order,
            updated: now_ms(),
        });
        Ok(())
    })
}

#[tauri::command]
fn update_project(
    app: AppHandle,
    st: State<'_, AppState>,
    id: String,
    name: String,
    color: String,
) -> Result<MutationResult, String> {
    let clean = name.trim().to_string();
    if clean.is_empty() {
        return Err("清单名称不能为空".into());
    }
    mutate(&app, &st, format!("重命名清单「{}」", clean), None, |store| {
        let p = store
            .data
            .projects
            .iter_mut()
            .find(|x| x.id == id)
            .ok_or_else(|| "清单不存在".to_string())?;
        p.name = clean;
        if !color.trim().is_empty() {
            p.color = color;
        }
        p.updated = now_ms();
        Ok(())
    })
}

#[tauri::command]
fn delete_project(
    app: AppHandle,
    st: State<'_, AppState>,
    id: String,
) -> Result<MutationResult, String> {
    mutate(&app, &st, "删除清单", Some("已删除清单，任务已移回收集箱".into()), |store| {
        let now = now_ms();
        if !id.trim().is_empty() {
            store.data.tombstones.insert(id.clone(), now);
        }
        store.data.projects.retain(|p| p.id != id);
        for t in &mut store.data.tasks {
            if t.project_id.as_deref() == Some(id.as_str()) {
                t.project_id = None;
                t.updated = now;
            }
        }
        Ok(())
    })
}

// ───────────────────────────── History ─────────────────────────────

#[tauri::command]
fn undo(app: AppHandle, st: State<'_, AppState>) -> Result<MutationResult, String> {
    let label = {
        let mut store = st.store.lock().unwrap();
        let mut hist = st.history.lock().unwrap();
        let lbl = hist
            .undo(&mut store.data)
            .ok_or_else(|| "没有可撤销的操作".to_string())?;
        if let Err(e) = store.save() {
            let _ = hist.redo(&mut store.data);
            store.last_error = Some(e.clone());
            return Err(format!("保存数据失败：{}", e));
        }
        lbl
    };
    Ok(MutationResult {
        state: build_payload(&app, &st),
        toast: Some(format!("已撤销：{}", label)),
        undoable: false,
    })
}

#[tauri::command]
fn redo(app: AppHandle, st: State<'_, AppState>) -> Result<MutationResult, String> {
    let label = {
        let mut store = st.store.lock().unwrap();
        let mut hist = st.history.lock().unwrap();
        let lbl = hist
            .redo(&mut store.data)
            .ok_or_else(|| "没有可重做的操作".to_string())?;
        if let Err(e) = store.save() {
            let _ = hist.undo(&mut store.data);
            store.last_error = Some(e.clone());
            return Err(format!("保存数据失败：{}", e));
        }
        lbl
    };
    Ok(MutationResult {
        state: build_payload(&app, &st),
        toast: Some(format!("已重做：{}", label)),
        undoable: false,
    })
}

// ───────────────────────────── Focus Timer ─────────────────────────────

#[tauri::command]
fn focus_start(
    app: AppHandle,
    st: State<'_, AppState>,
    mode: String,
    duration_mins: u32,
    target_kind: String,
    target_id: Option<u64>,
    target_title: String,
) -> FocusSnapshot {
    let snap = st.focus.start(
        FocusMode::parse(&mode),
        duration_mins,
        FocusTarget {
            kind: target_kind,
            id: target_id,
            title: if target_title.trim().is_empty() {
                "自由专注".into()
            } else {
                target_title
            },
        },
    );
    let _ = app.emit("focus:state", &snap);
    snap
}

#[tauri::command]
fn focus_pause(app: AppHandle, st: State<'_, AppState>) -> FocusSnapshot {
    let snap = st.focus.pause();
    let _ = app.emit("focus:state", &snap);
    snap
}

#[tauri::command]
fn focus_resume(app: AppHandle, st: State<'_, AppState>) -> FocusSnapshot {
    let snap = st.focus.resume();
    let _ = app.emit("focus:state", &snap);
    snap
}

#[tauri::command]
fn focus_cancel(app: AppHandle, st: State<'_, AppState>) -> FocusSnapshot {
    let snap = st.focus.cancel();
    let _ = app.emit("focus:state", &snap);
    snap
}

#[tauri::command]
fn focus_dismiss_finished(app: AppHandle, st: State<'_, AppState>) -> FocusSnapshot {
    let snap = st.focus.dismiss_finished();
    let _ = app.emit("focus:state", &snap);
    snap
}

#[tauri::command]
fn focus_complete_early(app: AppHandle, st: State<'_, AppState>) -> FullStatePayload {
    let _ = st.focus.complete_early(&st.store, &app);
    build_payload(&app, &st)
}

#[tauri::command]
fn focus_set_target(
    app: AppHandle,
    st: State<'_, AppState>,
    target_kind: String,
    target_id: Option<u64>,
    target_title: String,
) -> FocusSnapshot {
    let snap = st.focus.set_target(FocusTarget {
        kind: target_kind,
        id: target_id,
        title: if target_title.trim().is_empty() {
            "自由专注".into()
        } else {
            target_title
        },
    });
    let _ = app.emit("focus:state", &snap);
    snap
}

// ───────────────────────────── Preferences & Desktop ─────────────────────────────

#[derive(Deserialize, Default)]
struct PrefsPatch {
    view: Option<String>,
    show_done: Option<bool>,
    flat: Option<bool>,
    cal_week_view: Option<bool>,
    cal_show_habits: Option<bool>,
    reduce_motion: Option<bool>,
    close_to_tray: Option<bool>,
    reminder_enabled: Option<bool>,
    reminder_hour: Option<u8>,
    reminder_min: Option<u8>,
    theme_mode: Option<String>,
    launch_at_startup: Option<bool>,
    hotkey: Option<String>,
    focus_default_mins: Option<u32>,
    focus_sound: Option<bool>,
    task_reminders_enabled: Option<bool>,
    sort_by: Option<String>,
    sidebar_collapsed: Option<bool>,
    calendar_month: Option<String>,
}

#[tauri::command]
fn update_prefs(
    app: AppHandle,
    st: State<'_, AppState>,
    patch: PrefsPatch,
) -> Result<FullStatePayload, String> {
    let mut need_theme: Option<String> = None;
    let mut need_hotkey: Option<String> = None;
    let mut need_autostart: Option<bool> = None;

    {
        let mut store = st.store.lock().unwrap();
        let prev_prefs = store.data.prefs.clone();
        let prev_theme = store.data.theme.clone();
        let mut new_theme_str: Option<String> = None;
        {
            let p = &mut store.data.prefs;
            if let Some(v) = patch.view {
                p.view = v;
            }
            if let Some(v) = patch.show_done {
                p.show_done = v;
            }
            if let Some(v) = patch.flat {
                p.flat = v;
            }
            if let Some(v) = patch.cal_week_view {
                p.cal_week_view = v;
            }
            if let Some(v) = patch.cal_show_habits {
                p.cal_show_habits = v;
            }
            if let Some(v) = patch.reduce_motion {
                p.reduce_motion = v;
            }
            if let Some(v) = patch.close_to_tray {
                p.close_to_tray = v;
            }
            if let Some(v) = patch.reminder_enabled {
                p.reminder_enabled = v;
            }
            if let Some(v) = patch.reminder_hour {
                p.reminder_hour = v.min(23);
            }
            if let Some(v) = patch.reminder_min {
                p.reminder_min = v.min(59);
            }
            if let Some(v) = patch.theme_mode {
                p.theme_mode = v.clone();
                new_theme_str = Some(if v == "light" { "paper".into() } else { "ink".into() });
                need_theme = Some(v);
            }
            if let Some(v) = patch.launch_at_startup {
                p.launch_at_startup = v;
                need_autostart = Some(v);
            }
            if let Some(v) = patch.hotkey {
                p.hotkey = v.clone();
                need_hotkey = Some(v);
            }
            if let Some(v) = patch.focus_default_mins {
                p.focus_default_mins = v.clamp(1, 180);
            }
            if let Some(v) = patch.focus_sound {
                p.focus_sound = v;
            }
            if let Some(v) = patch.task_reminders_enabled {
                p.task_reminders_enabled = v;
            }
            if let Some(v) = patch.sort_by {
                p.sort_by = v;
            }
            if let Some(v) = patch.sidebar_collapsed {
                p.sidebar_collapsed = v;
            }
            if let Some(v) = patch.calendar_month {
                p.calendar_month = v;
            }
        }
        if let Some(ts) = new_theme_str {
            store.data.theme = ts;
        }
        if let Err(e) = store.save() {
            store.data.prefs = prev_prefs;
            store.data.theme = prev_theme;
            store.last_error = Some(e.clone());
            return Err(format!("保存数据失败：{}", e));
        }
    }

    if let Some(mode) = need_theme {
        sync_window_theme(&app, &mode);
    }
    if let Some(hk) = need_hotkey {
        let ok = register_global_hotkey(&app, &hk);
        *st.hotkey_active.lock().unwrap() = ok;
    }
    if let Some(enable) = need_autostart {
        let mgr = app.autolaunch();
        let res = if enable { mgr.enable() } else { mgr.disable() };
        if let Err(e) = res {
            return Err(format!("开机自启动设置失败：{}", e));
        }
    }

    Ok(build_payload(&app, &st))
}

#[tauri::command]
fn preview_import_json(path: String) -> Result<ImportPreview, String> {
    io_export::preview_json_file(&PathBuf::from(path))
}

#[tauri::command]
fn import_json(
    app: AppHandle,
    st: State<'_, AppState>,
    path: String,
    mode: String,
) -> Result<(MutationResult, ImportSummary), String> {
    let mut summary_out: Option<ImportSummary> = None;
    let label = if mode == "replace" {
        "覆盖导入 JSON 数据"
    } else {
        "合并导入 JSON 数据"
    };
    let res = mutate(&app, &st, label, None, |store| {
        let summary = io_export::import_json_file(&mut store.data, &PathBuf::from(&path), &mode)?;
        summary_out = Some(summary);
        Ok(())
    })?;
    let summary = summary_out.unwrap();
    let toast = format!(
        "导入完成：新增 {} 条任务、{} 个习惯（合并 {} 个）",
        summary.added_tasks, summary.added_habits, summary.merged_habits
    );
    Ok((
        MutationResult {
            toast: Some(toast),
            ..res
        },
        summary,
    ))
}

#[tauri::command]
fn export_data(
    st: State<'_, AppState>,
    kind: String,
    dest_path: Option<String>,
) -> Result<String, String> {
    let data = st.store.lock().unwrap().data.clone();
    let (prefix, ext, content) = match kind.as_str() {
        "json" => ("theother-backup", "json", io_export::render_json(&data)?),
        "md_daily" => (
            "theother-daily",
            "md",
            io_export::render_markdown_report(&data, 1),
        ),
        "md_weekly" => (
            "theother-weekly",
            "md",
            io_export::render_markdown_report(&data, 7),
        ),
        "csv" => ("theother-tasks", "csv", io_export::render_tasks_csv(&data)),
        _ => return Err("不支持的导出类型".into()),
    };

    if let Some(p) = dest_path.filter(|s| !s.trim().is_empty()) {
        std::fs::write(&p, content.as_bytes()).map_err(|e| format!("写入文件失败：{}", e))?;
        Ok(p)
    } else {
        let written = io_export::write_default_export(prefix, ext, &content)?;
        Ok(written.display().to_string())
    }
}

#[tauri::command]
fn open_folder(app: AppHandle, which: String) -> Result<(), String> {
    let dir = match which.as_str() {
        "exports" => {
            let d = exports_dir();
            let _ = std::fs::create_dir_all(&d);
            d
        }
        _ => {
            let d = app_dir();
            let _ = std::fs::create_dir_all(&d);
            d
        }
    };
    app.opener()
        .open_path(dir.display().to_string(), None::<&str>)
        .map_err(|e| format!("无法打开文件夹：{}", e))
}

#[tauri::command]
fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("无效的网址".into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("无法打开网页：{}", e))
}

#[tauri::command]
async fn download_and_install_update(
    app: AppHandle,
    st: State<'_, UpdaterState>,
    url: String,
    file_name: String,
) -> Result<UpdateInstallOutcome, String> {
    updater::download_and_install(
        app,
        st.downloading.clone(),
        st.cancelled.clone(),
        url,
        file_name,
    )
    .await
}

#[tauri::command]
fn cancel_update_download(st: State<'_, UpdaterState>) {
    st.cancelled
        .store(true, std::sync::atomic::Ordering::SeqCst);
}

#[tauri::command]
fn get_install_mode() -> String {
    updater::detect_install_mode()
}

#[tauri::command]
fn test_notification(app: AppHandle) -> Result<(), String> {
    app.notification()
        .builder()
        .title("The Other 通知测试")
        .body("桌面提醒与后台专注通知工作正常。")
        .show()
        .map_err(|e| format!("发送通知失败：{}", e))
}

#[tauri::command]
fn dismiss_load_banner(app: AppHandle, st: State<'_, AppState>) -> FullStatePayload {
    {
        let mut store = st.store.lock().unwrap();
        if !matches!(store.load_state, LoadState::Newer { .. }) {
            store.load_state = LoadState::Loaded;
        }
    }
    build_payload(&app, &st)
}

// ───────────────────────────── App Bootstrap ─────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    updater::cleanup_old_exe();
    let store = Arc::new(Mutex::new(Store::load()));
    let focus_engine = BackgroundEngine::new();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_and_focus_main(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_opener::init())
        .manage(UpdaterState::default())
        .manage(AppState {
            store: store.clone(),
            history: Mutex::new(History::default()),
            focus: focus_engine.clone(),
            hotkey_active: Mutex::new(false),
        })
        .setup(move |app| {
            let handle = app.handle().clone();

            // 1. Restore saved window geometry & theme
            let (theme_mode, hotkey, saved_w, saved_h, saved_x, saved_y, saved_max) = {
                let s = store.lock().unwrap();
                let p = &s.data.prefs;
                (
                    p.theme_mode.clone(),
                    p.hotkey.clone(),
                    p.window_width,
                    p.window_height,
                    p.window_x,
                    p.window_y,
                    p.window_maximized,
                )
            };

            sync_window_theme(&handle, &theme_mode);

            if let Some(win) = app.get_webview_window("main") {
                if let (Some(w), Some(h)) = (saved_w, saved_h) {
                    if w >= 800 && h >= 540 && w <= 4000 && h <= 3000 {
                        let _ = win.set_size(PhysicalSize::new(w, h));
                    }
                }
                if let (Some(x), Some(y)) = (saved_x, saved_y) {
                    if x > -2000 && x < 6000 && y > -1000 && y < 4000 {
                        let _ = win.set_position(PhysicalPosition::new(x, y));
                    }
                }
                if saved_max {
                    let _ = win.maximize();
                }
            }

            // 2. Register global hotkey
            let hk_ok = register_global_hotkey(&handle, &hotkey);
            *app.state::<AppState>().hotkey_active.lock().unwrap() = hk_ok;

            // 3. System tray icon (native Tauri v2 — survives Explorer restart automatically!)
            let show_i = MenuItem::with_id(app, "show", "显示 / 隐藏窗口", true, None::<&str>)?;
            let focus_i = MenuItem::with_id(app, "focus_toggle", "暂停 / 继续专注", true, None::<&str>)?;
            let new_task_i = MenuItem::with_id(app, "new_task", "快速新建任务", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_i = MenuItem::with_id(app, "quit", "退出 The Other", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &focus_i, &new_task_i, &sep, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .tooltip("The Other — 习惯打卡与待办")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => toggle_main_window(app),
                    "focus_toggle" => {
                        let st = app.state::<AppState>();
                        let snap = st.focus.toggle_pause();
                        let _ = app.emit("focus:state", &snap);
                    }
                    "new_task" => {
                        show_and_focus_main(app);
                        let _ = app.emit("ui:quick-new-task", ());
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app);

            // 4. Spawn background focus + reminder engine thread
            BackgroundEngine::spawn_worker(focus_engine.clone(), store.clone(), handle);

            Ok(())
        })
        .on_window_event(|window, event| {
            let app = window.app_handle();
            let st = app.state::<AppState>();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    let close_to_tray = st.store.lock().unwrap().data.prefs.close_to_tray;
                    // Save current geometry before hiding/closing
                    save_window_geometry(window, &st);
                    if close_to_tray {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
                WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                    // Only save non-minimized bounds
                    if !window.is_minimized().unwrap_or(false) {
                        save_window_geometry_mem_only(window, &st);
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_state,
            create_task,
            update_task,
            toggle_task,
            delete_task,
            reorder_task,
            restage_task,
            reschedule_task,
            clear_completed_tasks,
            create_habit,
            update_habit,
            toggle_habit_day,
            step_habit_count,
            set_habit_note,
            toggle_habit_skip,
            archive_habit,
            resume_habit,
            delete_habit,
            reorder_habits,
            import_task_to_habit,
            create_project,
            update_project,
            delete_project,
            undo,
            redo,
            focus_start,
            focus_pause,
            focus_resume,
            focus_cancel,
            focus_dismiss_finished,
            focus_complete_early,
            focus_set_target,
            update_prefs,
            preview_import_json,
            import_json,
            export_data,
            open_folder,
            open_external_url,
            download_and_install_update,
            cancel_update_download,
            get_install_mode,
            test_notification,
            dismiss_load_banner,
        ])
        .run(tauri::generate_context!())
        .expect("error while running The Other v2");
}

fn save_window_geometry_mem_only(window: &tauri::Window, st: &AppState) {
    let maximized = window.is_maximized().unwrap_or(false);
    if let Ok(mut store) = st.store.lock() {
        store.data.prefs.window_maximized = maximized;
        if !maximized {
            if let Ok(sz) = window.inner_size() {
                if sz.width >= 600 && sz.height >= 400 {
                    store.data.prefs.window_width = Some(sz.width);
                    store.data.prefs.window_height = Some(sz.height);
                }
            }
            if let Ok(pos) = window.outer_position() {
                store.data.prefs.window_x = Some(pos.x);
                store.data.prefs.window_y = Some(pos.y);
            }
        }
    }
}

fn save_window_geometry(window: &tauri::Window, st: &AppState) {
    save_window_geometry_mem_only(window, st);
    if let Ok(mut store) = st.store.lock() {
        let _ = store.save();
    }
}
