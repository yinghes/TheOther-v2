//! Data Import & Export: JSON (Merge/Replace), Markdown reports, UTF-8 BOM CSV.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::{Days, Local};
use serde::Serialize;

use crate::model::{
    date_str, exports_dir, parse_date, sanitize_data, today, Data, FocusSession, Habit, Project,
    Task, CURRENT_SCHEMA,
};

#[derive(Clone, Debug, Serialize)]
pub struct ImportPreview {
    pub path: String,
    pub task_count: usize,
    pub habit_count: usize,
    pub project_count: usize,
    pub focus_count: usize,
    pub schema: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct ImportSummary {
    pub added_tasks: usize,
    pub added_habits: usize,
    pub merged_habits: usize,
    pub added_projects: usize,
    pub added_sessions: usize,
}

pub fn preview_json_file(path: &Path) -> Result<ImportPreview, String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("无法读取文件：{}", e))?;
    let incoming: Data =
        serde_json::from_str(&raw).map_err(|e| format!("JSON 格式无效：{}", e))?;
    Ok(ImportPreview {
        path: path.display().to_string(),
        task_count: incoming.tasks.len(),
        habit_count: incoming.habits.len(),
        project_count: incoming.projects.len(),
        focus_count: incoming.focus_sessions.len(),
        schema: incoming.schema,
    })
}

/// Imports JSON into `target`. Mode: "merge" | "replace".
/// Schema 6 merge uses `uid` + `updated` LWW + `tombstones`, with graceful legacy v1/v5 fallback.
pub fn import_json_file(
    target: &mut Data,
    path: &Path,
    mode: &str,
) -> Result<ImportSummary, String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("无法读取文件：{}", e))?;
    let mut incoming: Data =
        serde_json::from_str(&raw).map_err(|e| format!("JSON 格式无效：{}", e))?;
    if incoming.schema > CURRENT_SCHEMA {
        return Err(format!(
            "备份文件版本 (Schema {}) 高于当前程序支持的版本 (Schema {})，请先升级应用",
            incoming.schema, CURRENT_SCHEMA
        ));
    }

    // Track legacy status & original UID presence before sanitize_data generates fresh UUIDs
    let incoming_is_legacy = incoming.schema < CURRENT_SCHEMA;
    let mut seen_in_task_uids: HashSet<String> = HashSet::new();
    let task_had_uid: Vec<bool> = incoming
        .tasks
        .iter()
        .map(|t| {
            let u = t.uid.trim();
            !u.is_empty() && seen_in_task_uids.insert(u.to_string())
        })
        .collect();
    let mut seen_in_habit_uids: HashSet<String> = HashSet::new();
    let habit_had_uid: Vec<bool> = incoming
        .habits
        .iter()
        .map(|h| {
            let u = h.uid.trim();
            !u.is_empty() && seen_in_habit_uids.insert(u.to_string())
        })
        .collect();

    sanitize_data(&mut incoming);

    if mode == "replace" {
        let summary = ImportSummary {
            added_tasks: incoming.tasks.len(),
            added_habits: incoming.habits.len(),
            merged_habits: 0,
            added_projects: incoming.projects.len(),
            added_sessions: incoming.focus_sessions.len(),
        };
        // Keep current desktop prefs (theme/hotkey/window geometry) so replacing data doesn't jar UI
        let keep_prefs = target.prefs.clone();
        *target = incoming;
        target.prefs = keep_prefs;
        sanitize_data(target);
        return Ok(summary);
    }

    // Merge mode (Schema 6: uid + updated LWW + tombstones)

    // 1. Merge tombstones: keep max(ts) per uid/project_id
    for (uid, ts) in incoming.tombstones {
        let entry = target.tombstones.entry(uid).or_insert(ts);
        if ts > *entry {
            *entry = ts;
        }
    }

    // 2. Merge custom fields definitions
    let existing_fields: HashSet<String> = target.fields.iter().map(|f| f.key.clone()).collect();
    for f in incoming.fields {
        if !existing_fields.contains(&f.key) {
            target.fields.push(f);
        }
    }

    // 3. Merge projects by id, respecting tombstones & newer updated
    let mut added_projects = 0;
    for p in incoming.projects {
        if matches!(target.tombstones.get(&p.id), Some(&del_ts) if del_ts > p.updated) {
            continue;
        }
        if let Some(existing) = target.projects.iter_mut().find(|x| x.id == p.id) {
            if p.updated > existing.updated {
                *existing = p;
            }
        } else {
            target.projects.push(p);
            added_projects += 1;
        }
    }
    target.projects.retain(|p| {
        !matches!(target.tombstones.get(&p.id), Some(&del_ts) if del_ts > p.updated)
    });

    // 4. Merge tasks by uid (legacy v1/v5 without uid falls back to task_signature)
    let mut next_id = target
        .tasks
        .iter()
        .map(|t| t.id)
        .max()
        .unwrap_or(0)
        .max(target.next_id);
    let mut next_order = target
        .tasks
        .iter()
        .map(|t| t.order)
        .fold(0.0_f64, f64::max);
    let mut added_tasks = 0;

    for (idx, mut t) in incoming.tasks.into_iter().enumerate() {
        let has_uid = task_had_uid.get(idx).copied().unwrap_or(false);
        if has_uid && matches!(target.tombstones.get(&t.uid), Some(&del_ts) if del_ts > t.updated) {
            continue;
        }

        let matched_idx = if has_uid {
            target
                .tasks
                .iter()
                .position(|x| !x.uid.trim().is_empty() && x.uid == t.uid)
                .or_else(|| {
                    let sig = task_signature(&t);
                    target
                        .tasks
                        .iter()
                        .position(|x| x.uid.trim().is_empty() && task_signature(x) == sig)
                })
        } else {
            let sig = task_signature(&t);
            target.tasks.iter().position(|x| task_signature(x) == sig)
        };

        if let Some(pos) = matched_idx {
            let existing = &mut target.tasks[pos];
            let local_id = existing.id;
            let local_uid = if existing.uid.trim().is_empty() && has_uid {
                t.uid.clone()
            } else {
                existing.uid.clone()
            };
            if t.updated > existing.updated {
                *existing = t;
                existing.id = local_id;
                if !has_uid && !local_uid.trim().is_empty() {
                    existing.uid = local_uid;
                }
            } else if existing.uid.trim().is_empty() && !local_uid.trim().is_empty() {
                existing.uid = local_uid;
            }
        } else {
            next_id += 1;
            next_order += 1.0;
            t.id = next_id;
            t.order = next_order;
            target.tasks.push(t);
            added_tasks += 1;
        }
    }
    target.tasks.retain(|t| {
        !matches!(target.tombstones.get(&t.uid), Some(&del_ts) if del_ts > t.updated)
    });
    target.next_id = next_id + 1;

    // 5. Merge habits by uid (fallback to trimmed name if either lacks uid or incoming is legacy v5)
    let mut added_habits = 0;
    let mut merged_habits = 0;
    let mut next_hid = target
        .habits
        .iter()
        .map(|h| h.id)
        .max()
        .unwrap_or(0)
        .max(target.next_habit_id);
    let mut next_horder = target
        .habits
        .iter()
        .map(|h| h.order)
        .fold(0.0_f64, f64::max);

    for (idx, mut h) in incoming.habits.into_iter().enumerate() {
        let has_uid = habit_had_uid.get(idx).copied().unwrap_or(false);
        if has_uid && matches!(target.tombstones.get(&h.uid), Some(&del_ts) if del_ts > h.updated) {
            continue;
        }

        let matched_idx = if has_uid {
            target
                .habits
                .iter()
                .position(|x| !x.uid.trim().is_empty() && x.uid == h.uid)
                .or_else(|| {
                    if incoming_is_legacy {
                        target
                            .habits
                            .iter()
                            .position(|x| x.name.trim() == h.name.trim())
                    } else {
                        target
                            .habits
                            .iter()
                            .position(|x| x.uid.trim().is_empty() && x.name.trim() == h.name.trim())
                    }
                })
        } else {
            target
                .habits
                .iter()
                .position(|x| x.name.trim() == h.name.trim())
        };

        if let Some(pos) = matched_idx {
            let existing = &mut target.habits[pos];
            if existing.uid.trim().is_empty() && has_uid {
                existing.uid = h.uid.clone();
            }
            merge_habit(existing, &h);
            merged_habits += 1;
        } else {
            next_hid += 1;
            next_horder += 1.0;
            h.id = next_hid;
            h.order = next_horder;
            target.habits.push(h);
            added_habits += 1;
        }
    }
    target.habits.retain(|h| {
        !matches!(target.tombstones.get(&h.uid), Some(&del_ts) if del_ts > h.updated)
    });
    target.next_habit_id = next_hid + 1;

    // 6. Merge focus sessions by ID & preserve max archived_focus_mins
    let task_id_by_uid: HashMap<String, u64> = target
        .tasks
        .iter()
        .map(|t| (t.uid.clone(), t.id))
        .collect();
    let habit_id_by_uid: HashMap<String, u64> = target
        .habits
        .iter()
        .map(|h| (h.uid.clone(), h.id))
        .collect();
    let mut existing_sids: HashSet<String> =
        target.focus_sessions.iter().map(|s| s.id.clone()).collect();
    let mut added_sessions = 0;
    for mut s in incoming.focus_sessions {
        if !existing_sids.contains(&s.id) {
            if let Some(ref tuid) = s.target_uid {
                match s.target_kind.as_str() {
                    "task" => {
                        if let Some(&lid) = task_id_by_uid.get(tuid) {
                            s.target_id = Some(lid);
                        }
                    }
                    "habit" => {
                        if let Some(&lid) = habit_id_by_uid.get(tuid) {
                            s.target_id = Some(lid);
                        }
                    }
                    _ => {}
                }
            }
            existing_sids.insert(s.id.clone());
            target.focus_sessions.push(s);
            added_sessions += 1;
        }
    }
    target.archived_focus_mins = target.archived_focus_mins.max(incoming.archived_focus_mins);

    sanitize_data(target);
    Ok(ImportSummary {
        added_tasks,
        added_habits,
        merged_habits,
        added_projects,
        added_sessions,
    })
}

fn task_signature(t: &Task) -> String {
    serde_json::json!({
        "title": t.title.trim(),
        "notes": t.notes.trim(),
        "done": t.done,
        "fields": &t.fields,
        "subtasks": &t.subtasks,
        "repeat": &t.repeat,
        "repeat_extra": &t.repeat_extra,
        "due_time": &t.due_time,
        "project_id": &t.project_id,
    })
    .to_string()
}

fn merge_habit(dst: &mut Habit, src: &Habit) {
    let src_newer = src.updated > dst.updated;

    for m in &src.marks {
        if !dst.marks.iter().any(|x| x == m) {
            dst.marks.push(m.clone());
        }
    }
    dst.marks.sort();
    dst.marks.dedup();

    for (k, v) in &src.counts {
        let entry = dst.counts.entry(k.clone()).or_insert(0);
        if *v > *entry {
            *entry = *v;
        }
    }

    for (k, v) in &src.notes {
        if v.trim().is_empty() {
            continue;
        }
        match dst.notes.get(k) {
            None => {
                dst.notes.insert(k.clone(), v.clone());
            }
            Some(cur) if cur.trim().is_empty() => {
                dst.notes.insert(k.clone(), v.clone());
            }
            Some(_) => {
                if src_newer {
                    dst.notes.insert(k.clone(), v.clone());
                }
            }
        }
    }

    for (k, v) in &src.focus_mins {
        let entry = dst.focus_mins.entry(k.clone()).or_insert(0);
        if *v > *entry {
            *entry = *v;
        }
    }

    for sk in &src.skips {
        if !dst.skips.iter().any(|x| x == sk) {
            dst.skips.push(sk.clone());
        }
    }
    dst.skips.sort();
    dst.skips.dedup();

    if src_newer {
        dst.name = src.name.clone();
        dst.weekly = src.weekly;
        dst.daily_target = src.daily_target;
        dst.schedule_days = src.schedule_days.clone();
        dst.archived = src.archived;
        dst.ended = src.ended.clone();
        dst.updated = src.updated;
    }
}

pub fn render_json(data: &Data) -> Result<String, String> {
    serde_json::to_string_pretty(data).map_err(|e| format!("JSON 序列化失败：{}", e))
}

fn esc_md(s: &str) -> String {
    s.replace('|', "\\|").replace('\n', " ")
}

pub fn render_markdown_report(data: &Data, days: u64) -> String {
    let end = today();
    let start = end - Days::new(days.saturating_sub(1));
    let mut out = String::new();
    let title = if days <= 1 {
        format!("# The Other 日报 ({})", date_str(end))
    } else {
        format!(
            "# The Other 周期报告 ({} ~ {})",
            date_str(start),
            date_str(end)
        )
    };
    out.push_str(&title);
    out.push_str("\n\n");

    let proj_map: BTreeMap<&str, &str> = data
        .projects
        .iter()
        .map(|p| (p.id.as_str(), p.name.as_str()))
        .collect();

    // 1. Habits table
    out.push_str("## 习惯打卡\n\n");
    out.push_str("| 习惯 | 区间打卡 | 当前连续 | 历史最长 | 专注分钟 | 状态 |\n");
    out.push_str("| --- | ---: | ---: | ---: | ---: | --- |\n");
    for h in &data.habits {
        let range_hits = h
            .marks
            .iter()
            .filter_map(|m| parse_date(m))
            .filter(|d| *d >= start && *d <= end)
            .count();
        let range_focus: u32 = h
            .focus_mins
            .iter()
            .filter_map(|(k, v)| parse_date(k).map(|d| (d, *v)))
            .filter(|(d, _)| *d >= start && *d <= end)
            .map(|(_, v)| v)
            .sum();
        let status = if h.archived { "已结束" } else { "进行中" };
        out.push_str(&format!(
            "| {} | {} 天 | {} 天 | {} 天 | {} min | {} |\n",
            esc_md(&h.name),
            range_hits,
            h.streak(end),
            h.best_streak(),
            range_focus,
            status
        ));
    }

    // 2. Tasks
    let done_tasks: Vec<&Task> = data.tasks.iter().filter(|t| t.done).collect();
    let open_tasks: Vec<&Task> = data.tasks.iter().filter(|t| !t.done).collect();

    out.push_str(&format!("\n## 待办任务（未完成 {} / 已完成 {}）\n\n", open_tasks.len(), done_tasks.len()));
    if !open_tasks.is_empty() {
        out.push_str("### 进行中\n");
        for t in &open_tasks {
            let proj = t
                .project_id
                .as_deref()
                .and_then(|id| proj_map.get(id))
                .map(|n| format!("[{}] ", n))
                .unwrap_or_default();
            let due = t
                .span()
                .map(|(s, e)| {
                    if s == e {
                        format!(" ({})", date_str(e))
                    } else {
                        format!(" ({} ~ {})", date_str(s), date_str(e))
                    }
                })
                .unwrap_or_default();
            let prio = t.f_str("priority");
            let prio_s = if prio.is_empty() {
                String::new()
            } else {
                format!(" [{}]", prio)
            };
            out.push_str(&format!("- [ ] {}{}{}{}\n", proj, esc_md(&t.title), prio_s, due));
        }
        out.push('\n');
    }

    if !done_tasks.is_empty() {
        out.push_str("### 已完成\n");
        for t in &done_tasks {
            out.push_str(&format!("- [x] {}\n", esc_md(&t.title)));
        }
        out.push('\n');
    }

    // 3. Focus summary
    let session_focus: u32 = data.focus_sessions.iter().map(|s| s.duration_mins).sum();
    let total_focus: u32 = data.archived_focus_mins.saturating_add(session_focus);
    out.push_str(&format!(
        "## 专注统计\n\n- 累计专注记录：{} 次，共 {} 分钟\n",
        data.focus_sessions.len(),
        total_focus
    ));

    out
}

fn csv_cell(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

pub fn render_tasks_csv(data: &Data) -> String {
    let proj_map: BTreeMap<&str, &str> = data
        .projects
        .iter()
        .map(|p| (p.id.as_str(), p.name.as_str()))
        .collect();

    let mut out = String::from("\u{FEFF}"); // UTF-8 BOM for Excel
    out.push_str("ID,标题,状态,清单,开始日期,截止日期,时间,优先级,标签,子任务,专注分钟,备注\n");
    for t in &data.tasks {
        let status = if t.done { "已完成" } else { "未完成" };
        let proj = t
            .project_id
            .as_deref()
            .and_then(|id| proj_map.get(id))
            .copied()
            .unwrap_or("收集箱");
        let (start, due) = match t.span() {
            Some((s, e)) => (date_str(s), date_str(e)),
            None => (String::new(), String::new()),
        };
        let due_time = t.due_time.as_deref().unwrap_or("");
        let prio = t.f_str("priority");
        let tags = t.f_list("tags").join(";");
        let subs = if t.subtasks.is_empty() {
            String::new()
        } else {
            let done_n = t.subtasks.iter().filter(|s| s.done).count();
            format!("{}/{}", done_n, t.subtasks.len())
        };
        let row = [
            t.id.to_string(),
            t.title.clone(),
            status.into(),
            proj.into(),
            start,
            due,
            due_time.into(),
            prio,
            tags,
            subs,
            t.focus_mins.to_string(),
            t.notes.clone(),
        ];
        out.push_str(&row.iter().map(|c| csv_cell(c)).collect::<Vec<_>>().join(","));
        out.push('\n');
    }
    out
}

pub fn write_default_export(filename_prefix: &str, ext: &str, content: &str) -> Result<PathBuf, String> {
    let dir = exports_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{}", e))?;
    let stamp = Local::now().format("%Y%m%d-%H%M%S");
    let path = dir.join(format!("{}-{}.{}", filename_prefix, stamp, ext));
    fs::write(&path, content.as_bytes()).map_err(|e| format!("写入文件失败：{}", e))?;
    Ok(path)
}

#[allow(dead_code)]
fn _keep_types(_p: &Project, _s: &FocusSession) {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::now_ms;
    use uuid::Uuid;

    fn write_temp_json(data: &Data) -> PathBuf {
        let path = std::env::temp_dir().join(format!("theother-io-test-{}.json", Uuid::new_v4()));
        fs::write(&path, serde_json::to_string_pretty(data).unwrap()).unwrap();
        path
    }

    #[test]
    fn high_schema_import_is_rejected() {
        let mut target = Data::default();
        let path = std::env::temp_dir().join(format!("theother-io-high-{}.json", Uuid::new_v4()));
        fs::write(&path, r#"{"schema": 99, "tasks": [], "habits": []}"#).unwrap();

        let err = import_json_file(&mut target, &path, "merge").unwrap_err();
        assert!(err.contains("Schema 99"), "unexpected error: {}", err);
        assert!(err.contains(&format!("Schema {}", CURRENT_SCHEMA)));

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn merge_completed_task_updates_in_place_without_duplicating() {
        let now = now_ms();
        let mut local = Data::default();
        let mut t_local = Task::new(42, "Ship v2.1", 1.0);
        t_local.uid = "task-uid-1".into();
        t_local.done = false;
        t_local.updated = now - 5_000;
        local.tasks.push(t_local);
        local.next_id = 43;

        let mut incoming = Data::default();
        let mut t_remote = Task::new(7, "Ship v2.1", 1.0);
        t_remote.uid = "task-uid-1".into();
        t_remote.done = true;
        t_remote.completed = Some(now);
        t_remote.updated = now;
        incoming.tasks.push(t_remote);

        let path = write_temp_json(&incoming);
        let summary = import_json_file(&mut local, &path, "merge").unwrap();
        let _ = fs::remove_file(&path);

        assert_eq!(summary.added_tasks, 0);
        assert_eq!(local.tasks.len(), 1);
        assert_eq!(local.tasks[0].id, 42, "local task id must be preserved");
        assert!(local.tasks[0].done, "newer remote completion must win");
    }

    #[test]
    fn merge_renamed_habit_with_same_uid_does_not_split() {
        let now = now_ms();
        let mut local = Data::default();
        let mut h_local = Habit::new(5, "Read", 1.0);
        h_local.uid = "habit-uid-1".into();
        h_local.marks = vec!["2026-12-01".into()];
        h_local.counts.insert("2026-12-01".into(), 1);
        h_local.notes.insert("2026-12-01".into(), "Old note".into());
        h_local.updated = now - 5_000;
        local.habits.push(h_local);
        local.next_habit_id = 6;

        let mut incoming = Data::default();
        let mut h_remote = Habit::new(9, "Deep Reading", 1.0);
        h_remote.uid = "habit-uid-1".into();
        h_remote.marks = vec!["2026-12-02".into()];
        h_remote.counts.insert("2026-12-01".into(), 3);
        h_remote.notes.insert("2026-12-01".into(), "Updated note".into());
        h_remote.skips = vec!["2026-12-03".into()];
        h_remote.daily_target = 2;
        h_remote.updated = now;
        incoming.habits.push(h_remote);

        let path = write_temp_json(&incoming);
        let summary = import_json_file(&mut local, &path, "merge").unwrap();
        let _ = fs::remove_file(&path);

        assert_eq!(summary.added_habits, 0);
        assert_eq!(summary.merged_habits, 1);
        assert_eq!(local.habits.len(), 1);
        let h = &local.habits[0];
        assert_eq!(h.id, 5);
        assert_eq!(h.name, "Deep Reading");
        assert_eq!(h.daily_target, 2);
        assert_eq!(h.marks, vec!["2026-12-01".to_string(), "2026-12-02".to_string()]);
        assert_eq!(h.skips, vec!["2026-12-03".to_string()]);
        assert_eq!(h.counts.get("2026-12-01").copied(), Some(3));
        assert_eq!(h.notes.get("2026-12-01").map(String::as_str), Some("Updated note"));
    }

    #[test]
    fn tombstone_prevents_task_resurrection_and_propagates_deletion() {
        let now = now_ms();

        // Case 1: local deleted task (has tombstone), incoming still has older task
        let mut local = Data::default();
        local.tombstones.insert("task-del-1".into(), now);

        let mut incoming = Data::default();
        let mut stale_task = Task::new(1, "Deleted Task", 1.0);
        stale_task.uid = "task-del-1".into();
        stale_task.updated = now - 10_000;
        incoming.tasks.push(stale_task);

        let path1 = write_temp_json(&incoming);
        import_json_file(&mut local, &path1, "merge").unwrap();
        let _ = fs::remove_file(&path1);
        assert!(local.tasks.is_empty(), "tombstone must prevent resurrection");

        // Case 2: local still has older task, incoming carries newer tombstone
        let mut local2 = Data::default();
        let mut old_local_task = Task::new(3, "To Be Deleted", 1.0);
        old_local_task.uid = "task-del-2".into();
        old_local_task.updated = now - 10_000;
        local2.tasks.push(old_local_task);

        let mut incoming2 = Data::default();
        incoming2.tombstones.insert("task-del-2".into(), now);
        incoming2.archived_focus_mins = 120;

        let path2 = write_temp_json(&incoming2);
        import_json_file(&mut local2, &path2, "merge").unwrap();
        let _ = fs::remove_file(&path2);
        assert!(local2.tasks.is_empty(), "incoming tombstone must delete stale local task");
        assert_eq!(local2.archived_focus_mins, 120);
    }

    #[test]
    fn legacy_v5_merge_falls_back_to_signature_and_habit_name() {
        let mut local = Data::default();
        let t_local = Task::new(1, "Legacy Compatible Task", 1.0);
        let h_local = Habit::new(1, "Daily Stretch", 1.0);
        local.tasks.push(t_local);
        local.habits.push(h_local);
        local.next_id = 2;
        local.next_habit_id = 2;

        let legacy_path =
            std::env::temp_dir().join(format!("theother-io-v5-{}.json", Uuid::new_v4()));
        let legacy_json = serde_json::json!({
            "schema": 5,
            "tasks": [
                {
                    "id": 99,
                    "title": "Legacy Compatible Task",
                    "notes": "",
                    "done": false,
                    "created": 1700000000000i64,
                    "updated": 1700000000000i64,
                    "order": 1.0
                }
            ],
            "habits": [
                {
                    "id": 88,
                    "name": "Daily Stretch",
                    "marks": ["2026-12-05"],
                    "created": 1700000000000i64,
                    "order": 1.0
                }
            ]
        });
        fs::write(&legacy_path, legacy_json.to_string()).unwrap();

        let summary = import_json_file(&mut local, &legacy_path, "merge").unwrap();
        let _ = fs::remove_file(&legacy_path);

        assert_eq!(summary.added_tasks, 0, "legacy task matched by signature should not duplicate");
        assert_eq!(summary.added_habits, 0, "legacy habit matched by name should not split");
        assert_eq!(summary.merged_habits, 1);
        assert_eq!(local.tasks.len(), 1);
        assert_eq!(local.habits.len(), 1);
        assert_eq!(local.habits[0].marks, vec!["2026-12-05".to_string()]);
    }
}
