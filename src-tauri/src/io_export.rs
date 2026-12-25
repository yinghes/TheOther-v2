//! Data Import & Export: JSON (Merge/Replace), Markdown reports, UTF-8 BOM CSV.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::{Days, Local};
use serde::Serialize;

use crate::model::{
    date_str, exports_dir, parse_date, sanitize_data, today, Data, FocusSession, Habit, Project,
    Task,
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
/// Fixes v1 bugs: preserves custom `fields`, `projects`, `subtasks`, `repeat`, `focus_sessions`,
/// sanitizes all dates/habits, and avoids losing distinct tasks on merge.
pub fn import_json_file(
    target: &mut Data,
    path: &Path,
    mode: &str,
) -> Result<ImportSummary, String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("无法读取文件：{}", e))?;
    let mut incoming: Data =
        serde_json::from_str(&raw).map_err(|e| format!("JSON 格式无效：{}", e))?;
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

    // Merge mode
    // 1. Merge custom fields definitions
    let existing_fields: HashSet<String> = target.fields.iter().map(|f| f.key.clone()).collect();
    for f in incoming.fields {
        if !existing_fields.contains(&f.key) {
            target.fields.push(f);
        }
    }

    // 2. Merge projects
    let mut existing_proj_ids: HashSet<String> =
        target.projects.iter().map(|p| p.id.clone()).collect();
    let mut added_projects = 0;
    for p in incoming.projects {
        if !existing_proj_ids.contains(&p.id) {
            existing_proj_ids.insert(p.id.clone());
            target.projects.push(p);
            added_projects += 1;
        }
    }

    // 3. Merge tasks (deduplicate by full semantic signature including subtasks & repeat)
    let mut existing_sigs: HashSet<String> = target.tasks.iter().map(task_signature).collect();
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

    for mut t in incoming.tasks {
        let sig = task_signature(&t);
        if existing_sigs.contains(&sig) {
            continue;
        }
        existing_sigs.insert(sig);
        next_id += 1;
        next_order += 1.0;
        t.id = next_id;
        t.order = next_order;
        target.tasks.push(t);
        added_tasks += 1;
    }
    target.next_id = next_id + 1;

    // 4. Merge habits by name (union marks/counts/notes/focus/skips)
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

    for mut h in incoming.habits {
        if let Some(existing) = target
            .habits
            .iter_mut()
            .find(|x| x.name.trim() == h.name.trim())
        {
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
    target.next_habit_id = next_hid + 1;

    // 5. Merge focus sessions by ID
    let mut existing_sids: HashSet<String> =
        target.focus_sessions.iter().map(|s| s.id.clone()).collect();
    let mut added_sessions = 0;
    for s in incoming.focus_sessions {
        if !existing_sids.contains(&s.id) {
            existing_sids.insert(s.id.clone());
            target.focus_sessions.push(s);
            added_sessions += 1;
        }
    }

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
        dst.notes.entry(k.clone()).or_insert_with(|| v.clone());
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
    let total_focus: u32 = data.focus_sessions.iter().map(|s| s.duration_mins).sum();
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
