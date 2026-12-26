//! Core data model & atomic persistence layer for The Other v2.
//! Schema 6 with one-way upgrade from v1/v5 `%APPDATA%\TheOther\store.json`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use chrono::{Datelike, Days, Local, NaiveDate, Weekday};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

pub type TaskId = u64;
pub const CURRENT_SCHEMA: u32 = 6;
pub const MAX_FOCUS_SESSIONS: usize = 2000;
const ORDER_EPS: f64 = 1e-6;

// ───────────────────────────── Time Helpers ─────────────────────────────

pub fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn today() -> NaiveDate {
    Local::now().date_naive()
}

pub fn today_str() -> String {
    date_str(today())
}

pub fn date_str(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

pub fn parse_date(s: &str) -> Option<NaiveDate> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    NaiveDate::parse_from_str(t, "%Y-%m-%d").ok()
}

pub fn parse_hhmm(s: &str) -> Option<(u32, u32)> {
    let t = s.trim();
    let (h, m) = t.split_once(':')?;
    let hh: u32 = h.parse().ok()?;
    let mm: u32 = m.parse().ok()?;
    if hh < 24 && mm < 60 {
        Some((hh, mm))
    } else {
        None
    }
}

pub fn days_in_month(year: i32, month: u32) -> u32 {
    let first = NaiveDate::from_ymd_opt(year, month, 1);
    let next = if month == 12 {
        NaiveDate::from_ymd_opt(year + 1, 1, 1)
    } else {
        NaiveDate::from_ymd_opt(year, month + 1, 1)
    };
    match (first, next) {
        (Some(a), Some(b)) => (b - a).num_days() as u32,
        _ => 30,
    }
}

// ───────────────────────────── Fields (v1 Compatible) ─────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FieldKind {
    Text,
    LongText,
    Number,
    Date,
    Select,
    MultiSelect,
    Checkbox,
    Rating,
    Progress,
    Formula,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FieldDef {
    pub key: String,
    pub label: String,
    pub kind: FieldKind,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub default: Value,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default)]
    pub show_in_list: bool,
    #[serde(default)]
    pub expr: String,
    #[serde(default)]
    pub hint: String,
}

fn default_source() -> String {
    "user".to_string()
}

// ───────────────────────────── Projects / Lists ─────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default = "default_project_color")]
    pub color: String,
    #[serde(default)]
    pub order: f64,
    #[serde(default)]
    pub updated: i64,
}

fn default_project_color() -> String {
    "#7C6FF7".to_string()
}

// ───────────────────────────── Tasks ─────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq)]
pub struct SubTask {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub done: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RepeatRule {
    Daily,
    Weekdays,
    Weekly,
    Monthly,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RepeatExtra {
    Yearly,
    EveryNDays { days: u32 },
    CustomWeekdays { days: Vec<u8> }, // 1 = Mon .. 7 = Sun
}

impl RepeatRule {
    pub fn next_date(self, d: NaiveDate, anchor_day: Option<u32>) -> NaiveDate {
        match self {
            RepeatRule::Daily => d + Days::new(1),
            RepeatRule::Weekdays => {
                let mut n = d + Days::new(1);
                while matches!(n.weekday(), Weekday::Sat | Weekday::Sun) {
                    n = n + Days::new(1);
                }
                n
            }
            RepeatRule::Weekly => d + Days::new(7),
            RepeatRule::Monthly => {
                let (y, m) = (d.year(), d.month());
                let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
                let desired = anchor_day.unwrap_or_else(|| d.day()).clamp(1, 31);
                let day = desired.min(days_in_month(ny, nm));
                NaiveDate::from_ymd_opt(ny, nm, day).unwrap_or(d)
            }
        }
    }
}

impl RepeatExtra {
    pub fn next_date(&self, d: NaiveDate, anchor_day: Option<u32>) -> NaiveDate {
        match self {
            RepeatExtra::Yearly => {
                let ny = d.year() + 1;
                let nm = d.month();
                let desired = anchor_day.unwrap_or_else(|| d.day()).clamp(1, 31);
                let day = desired.min(days_in_month(ny, nm));
                NaiveDate::from_ymd_opt(ny, nm, day).unwrap_or(d)
            }
            RepeatExtra::EveryNDays { days } => {
                let step = (*days).max(1) as u64;
                d + Days::new(step)
            }
            RepeatExtra::CustomWeekdays { days } => {
                if days.is_empty() {
                    return d + Days::new(1);
                }
                let mut cur = d + Days::new(1);
                for _ in 0..8 {
                    let wd = cur.weekday().number_from_monday() as u8;
                    if days.contains(&wd) {
                        return cur;
                    }
                    cur = cur + Days::new(1);
                }
                d + Days::new(1)
            }
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Task {
    pub id: TaskId,
    #[serde(default)]
    pub uid: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub created: i64,
    #[serde(default)]
    pub updated: i64,
    #[serde(default)]
    pub completed: Option<i64>,
    #[serde(default)]
    pub order: f64,
    #[serde(default)]
    pub fields: BTreeMap<String, Value>,
    #[serde(default)]
    pub subtasks: Vec<SubTask>,
    #[serde(default)]
    pub repeat: Option<RepeatRule>,
    // ── v2 additive fields (safe for v1 deserialization) ──
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat_extra: Option<RepeatExtra>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat_anchor_day: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due_time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default)]
    pub focus_mins: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reminded_date: Option<String>,
}

impl Task {
    pub fn new(id: TaskId, title: &str, order: f64) -> Self {
        let now = now_ms();
        Task {
            id,
            uid: Uuid::new_v4().to_string(),
            title: title.to_string(),
            notes: String::new(),
            done: false,
            created: now,
            updated: now,
            completed: None,
            order,
            fields: BTreeMap::new(),
            subtasks: Vec::new(),
            repeat: None,
            repeat_extra: None,
            repeat_anchor_day: None,
            due_time: None,
            project_id: None,
            focus_mins: 0,
            reminded_date: None,
        }
    }

    pub fn f_str(&self, key: &str) -> String {
        match self.fields.get(key) {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Number(n)) => n.to_string(),
            Some(Value::Bool(b)) => if *b { "1".into() } else { String::new() },
            _ => String::new(),
        }
    }

    pub fn f_list(&self, key: &str) -> Vec<String> {
        match self.fields.get(key) {
            Some(Value::Array(a)) => a
                .iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect(),
            Some(Value::String(s)) if !s.is_empty() => s
                .split(',')
                .map(|x| x.trim().to_string())
                .filter(|x| !x.is_empty())
                .collect(),
            _ => Vec::new(),
        }
    }

    pub fn span(&self) -> Option<(NaiveDate, NaiveDate)> {
        let s = parse_date(&self.f_str("start"));
        let d = parse_date(&self.f_str("due"));
        match (s, d) {
            (Some(a), Some(b)) => Some(if a <= b { (a, b) } else { (b, a) }),
            (Some(a), None) => Some((a, a)),
            (None, Some(b)) => Some((b, b)),
            (None, None) => None,
        }
    }

    pub fn set_span(&mut self, span: Option<(NaiveDate, NaiveDate)>) {
        match span {
            None => {
                self.fields.remove("start");
                self.fields.remove("due");
            }
            Some((a, b)) => {
                let (s, e) = if a <= b { (a, b) } else { (b, a) };
                if s == e {
                    self.fields.remove("start");
                    self.fields.insert("due".into(), Value::String(date_str(e)));
                } else {
                    self.fields
                        .insert("start".into(), Value::String(date_str(s)));
                    self.fields.insert("due".into(), Value::String(date_str(e)));
                }
                if self.repeat.is_some() || self.repeat_extra.is_some() {
                    self.repeat_anchor_day = Some(s.day());
                }
            }
        }
    }

    pub fn has_repeat(&self) -> bool {
        self.repeat.is_some() || self.repeat_extra.is_some()
    }

    /// Generates the next occurrence when a recurring task is completed.
    /// Fixes v1 multi-day drift: advances from `start` (not `due`), preserving exact `span_days`
    /// and monthly/yearly anchor day (so Jan 31 -> Feb 28 -> Mar 31).
    pub fn spawn_next_occurrence(&self, next_id: TaskId, next_order: f64) -> Option<Task> {
        if !self.has_repeat() {
            return None;
        }
        let (base_start, span_days) = match self.span() {
            Some((s, e)) => (s, (e - s).num_days().max(0)),
            None => (today(), 0),
        };
        let anchor = self.repeat_anchor_day.or_else(|| Some(base_start.day()));
        let new_start = if let Some(extra) = &self.repeat_extra {
            extra.next_date(base_start, anchor)
        } else if let Some(rule) = self.repeat {
            rule.next_date(base_start, anchor)
        } else {
            return None;
        };
        let new_end = new_start + Days::new(span_days as u64);

        let now = now_ms();
        let mut next = self.clone();
        next.id = next_id;
        next.uid = Uuid::new_v4().to_string();
        next.done = false;
        next.created = now;
        next.updated = now;
        next.completed = None;
        next.order = next_order;
        next.focus_mins = 0;
        next.reminded_date = None;
        next.repeat_anchor_day = anchor;
        for st in &mut next.subtasks {
            st.done = false;
        }
        next.set_span(Some((new_start, new_end)));
        // Preserve original anchor day even if February clamped `new_start.day()`
        next.repeat_anchor_day = anchor;
        Some(next)
    }
}

// ───────────────────────────── Habits ─────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Habit {
    pub id: u64,
    #[serde(default)]
    pub uid: String,
    pub name: String,
    #[serde(default)]
    pub marks: Vec<String>,
    #[serde(default)]
    pub created: i64,
    #[serde(default)]
    pub updated: i64,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub ended: Option<String>,
    #[serde(default)]
    pub order: f64,
    /// Weekly target count; 0 = unlimited / use schedule_days
    #[serde(default)]
    pub weekly: u8,
    /// Daily target count (1 = simple check-in, >1 = counter habit)
    #[serde(default = "default_daily_target")]
    pub daily_target: u16,
    #[serde(default)]
    pub counts: BTreeMap<String, u16>,
    #[serde(default)]
    pub notes: BTreeMap<String, String>,
    #[serde(default)]
    pub focus_mins: BTreeMap<String, u32>,
    // ── v2 additive fields ──
    /// Scheduled weekdays (1 = Mon .. 7 = Sun). Empty means every day / weekly flexible.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub schedule_days: Vec<u8>,
    /// Rest / skip dates (`YYYY-MM-DD`) that do not break streaks.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skips: Vec<String>,
}

fn default_daily_target() -> u16 {
    1
}

impl Habit {
    pub fn new(id: u64, name: &str, order: f64) -> Self {
        let now = now_ms();
        Habit {
            id,
            uid: Uuid::new_v4().to_string(),
            name: name.to_string(),
            marks: Vec::new(),
            created: now,
            updated: now,
            archived: false,
            ended: None,
            order,
            weekly: 0,
            daily_target: 1,
            counts: BTreeMap::new(),
            notes: BTreeMap::new(),
            focus_mins: BTreeMap::new(),
            schedule_days: Vec::new(),
            skips: Vec::new(),
        }
    }

    pub fn is_scheduled(&self, d: NaiveDate) -> bool {
        if self.schedule_days.is_empty() {
            return true;
        }
        let wd = d.weekday().number_from_monday() as u8;
        self.schedule_days.contains(&wd)
    }

    pub fn is_skipped(&self, d: NaiveDate) -> bool {
        let s = date_str(d);
        self.skips.iter().any(|x| x == &s)
    }

    pub fn toggle_skip(&mut self, d: NaiveDate) -> bool {
        let s = date_str(d);
        self.updated = now_ms();
        if let Some(i) = self.skips.iter().position(|x| x == &s) {
            self.skips.remove(i);
            false
        } else {
            self.skips.push(s);
            self.skips.sort();
            self.skips.dedup();
            true
        }
    }

    pub fn hit(&self, d: NaiveDate) -> bool {
        let s = date_str(d);
        self.marks.iter().any(|m| m == &s)
    }

    pub fn count_on(&self, d: NaiveDate) -> u16 {
        let s = date_str(d);
        if let Some(&n) = self.counts.get(&s) {
            return n;
        }
        if self.hit(d) {
            self.daily_target.max(1)
        } else {
            0
        }
    }

    /// Safely updates daily_target without retroactively inflating past counts
    /// and reconciles today's mark status immediately.
    pub fn set_daily_target(&mut self, new_target: u16) {
        let old_target = self.daily_target.max(1);
        let target = new_target.clamp(1, 99);
        // Backfill explicit counts for legacy marked days before changing target
        for m in &self.marks {
            self.counts.entry(m.clone()).or_insert(old_target);
        }
        self.daily_target = target;
        // Reconcile today's completion status against new target
        let t_str = today_str();
        let today_count = self.counts.get(&t_str).copied().unwrap_or(0);
        if today_count >= target {
            if !self.marks.iter().any(|m| m == &t_str) {
                self.marks.push(t_str);
                self.marks.sort();
                self.marks.dedup();
            }
        } else {
            self.marks.retain(|m| m != &t_str);
        }
        self.updated = now_ms();
    }

    /// Toggles full completion on date `d`, keeping `counts` and `marks` strictly synchronized.
    pub fn toggle_day(&mut self, d: NaiveDate) -> bool {
        let s = date_str(d);
        let target = self.daily_target.max(1);
        self.updated = now_ms();
        if let Some(i) = self.marks.iter().position(|m| m == &s) {
            self.marks.remove(i);
            self.counts.remove(&s);
            false
        } else {
            self.marks.push(s.clone());
            self.marks.sort();
            self.marks.dedup();
            self.counts.insert(s.clone(), target);
            self.skips.retain(|x| x != &s);
            true
        }
    }

    /// Steps count by `delta` and synchronizes `marks`.
    pub fn step_count(&mut self, d: NaiveDate, delta: i32) -> u16 {
        let target = self.daily_target.max(1) as i32;
        let cur = self.count_on(d) as i32;
        let next = (cur + delta).clamp(0, 999) as u16;
        let s = date_str(d);
        if next == 0 {
            self.counts.remove(&s);
        } else {
            self.counts.insert(s.clone(), next);
        }
        if next as i32 >= target {
            if !self.marks.iter().any(|m| m == &s) {
                self.marks.push(s.clone());
                self.marks.sort();
                self.marks.dedup();
            }
            self.skips.retain(|x| x != &s);
        } else {
            self.marks.retain(|m| m != &s);
        }
        self.updated = now_ms();
        next
    }

    pub fn set_note(&mut self, d: NaiveDate, text: String) {
        let s = date_str(d);
        if text.trim().is_empty() {
            self.notes.remove(&s);
        } else {
            self.notes.insert(s, text.trim().to_string());
        }
        self.updated = now_ms();
    }

    pub fn add_focus_mins(&mut self, d: NaiveDate, mins: u32) {
        if mins == 0 {
            return;
        }
        *self.focus_mins.entry(date_str(d)).or_insert(0) += mins;
        self.updated = now_ms();
    }

    #[allow(dead_code)]
    pub fn total_focus_mins(&self) -> u32 {
        self.focus_mins.values().copied().sum()
    }

    pub fn end(&mut self, d: NaiveDate) {
        self.archived = true;
        self.ended = Some(date_str(d));
        self.updated = now_ms();
    }

    pub fn resume(&mut self) {
        self.archived = false;
        self.ended = None;
        self.updated = now_ms();
    }

    /// Current streak respecting `schedule_days` and `skips`.
    pub fn streak(&self, today: NaiveDate) -> i64 {
        let mut d = if self.hit(today) {
            today
        } else {
            today - Days::new(1)
        };
        let mut n = 0i64;
        let mut rest_guard = 0u32;
        loop {
            if self.hit(d) {
                n += 1;
                rest_guard = 0;
            } else if !self.is_scheduled(d) || self.is_skipped(d) {
                rest_guard += 1;
                if rest_guard > 366 {
                    break;
                }
            } else {
                break;
            }
            d = d - Days::new(1);
            if n > 3650 {
                break;
            }
        }
        n
    }

    pub fn best_streak(&self) -> i64 {
        let mut days: Vec<NaiveDate> = self.marks.iter().filter_map(|m| parse_date(m)).collect();
        if days.is_empty() {
            return 0;
        }
        days.sort();
        days.dedup();
        let start = days[0];
        let end = *days.last().unwrap();
        let mark_set: HashSet<NaiveDate> = days.into_iter().collect();
        let mut best = 0i64;
        let mut run = 0i64;
        let mut cur = start;
        while cur <= end {
            if mark_set.contains(&cur) {
                run += 1;
                if run > best {
                    best = run;
                }
            } else if self.is_scheduled(cur) && !self.is_skipped(cur) {
                run = 0;
            }
            cur = cur + Days::new(1);
        }
        best
    }
}

// ───────────────────────────── Focus Sessions ─────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct FocusSession {
    pub id: String,
    pub started_at: i64,
    pub ended_at: i64,
    pub duration_mins: u32,
    /// "countdown" | "stopwatch" | "break"
    pub mode: String,
    /// "habit" | "task" | "free"
    pub target_kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_uid: Option<String>,
    #[serde(default)]
    pub target_title: String,
}

// ───────────────────────────── Preferences ─────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Prefs {
    #[serde(default = "d_view")]
    pub view: String,
    #[serde(default)]
    pub show_done: bool,
    #[serde(default = "d_true")]
    pub group_by_date: bool,
    #[serde(default)]
    pub rail_labels: bool,
    #[serde(default)]
    pub calendar_month: String,
    #[serde(default = "d_filter")]
    pub filter: String,
    #[serde(default)]
    pub flat: bool,
    #[serde(default)]
    pub cal_week_view: bool,
    #[serde(default = "d_true")]
    pub cal_show_habits: bool,
    #[serde(default)]
    pub reduce_motion: bool,
    #[serde(default = "d_true")]
    pub close_to_tray: bool,
    #[serde(default = "d_true")]
    pub reminder_enabled: bool,
    #[serde(default = "d_remind_hour")]
    pub reminder_hour: u8,
    #[serde(default = "d_remind_min")]
    pub reminder_min: u8,
    // ── v2 additive preferences ──
    #[serde(default = "d_theme_mode")]
    pub theme_mode: String,
    #[serde(default)]
    pub launch_at_startup: bool,
    #[serde(default = "d_hotkey")]
    pub hotkey: String,
    #[serde(default = "d_focus_mins")]
    pub focus_default_mins: u32,
    #[serde(default = "d_true")]
    pub focus_sound: bool,
    #[serde(default = "d_true")]
    pub task_reminders_enabled: bool,
    #[serde(default = "d_sort_by")]
    pub sort_by: String,
    #[serde(default)]
    pub sidebar_collapsed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_x: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_y: Option<i32>,
    #[serde(default)]
    pub window_maximized: bool,
}

fn d_view() -> String {
    "checkin".to_string()
}
fn d_true() -> bool {
    true
}
fn d_filter() -> String {
    "open".to_string()
}
fn d_remind_hour() -> u8 {
    21
}
fn d_remind_min() -> u8 {
    30
}
fn d_theme_mode() -> String {
    "dark".to_string()
}
fn d_hotkey() -> String {
    "Alt+Shift+O".to_string()
}
fn d_focus_mins() -> u32 {
    25
}
fn d_sort_by() -> String {
    "manual".to_string()
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs {
            view: d_view(),
            show_done: false,
            group_by_date: true,
            rail_labels: true,
            calendar_month: String::new(),
            filter: d_filter(),
            flat: false,
            cal_week_view: false,
            cal_show_habits: true,
            reduce_motion: false,
            close_to_tray: true,
            reminder_enabled: true,
            reminder_hour: d_remind_hour(),
            reminder_min: d_remind_min(),
            theme_mode: d_theme_mode(),
            launch_at_startup: false,
            hotkey: d_hotkey(),
            focus_default_mins: d_focus_mins(),
            focus_sound: true,
            task_reminders_enabled: true,
            sort_by: d_sort_by(),
            sidebar_collapsed: false,
            window_width: None,
            window_height: None,
            window_x: None,
            window_y: None,
            window_maximized: false,
        }
    }
}

// ───────────────────────────── Store Data ─────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Data {
    #[serde(default = "d_schema")]
    pub schema: u32,
    #[serde(default = "d_theme")]
    pub theme: String,
    #[serde(default)]
    pub next_id: u64,
    #[serde(default)]
    pub tasks: Vec<Task>,
    #[serde(default)]
    pub fields: Vec<FieldDef>,
    #[serde(default)]
    pub disabled: Vec<String>,
    #[serde(default)]
    pub habits: Vec<Habit>,
    #[serde(default)]
    pub next_habit_id: u64,
    #[serde(default)]
    pub prefs: Prefs,
    // ── v2 additive collections ──
    #[serde(default)]
    pub projects: Vec<Project>,
    #[serde(default)]
    pub focus_sessions: Vec<FocusSession>,
    // ── Schema 6 sync & history preservation fields ──
    #[serde(default)]
    pub tombstones: BTreeMap<String, i64>,
    #[serde(default)]
    pub archived_focus_mins: u32,
}

impl Data {
    /// Appends a focus session and caps `focus_sessions` to `MAX_FOCUS_SESSIONS`,
    /// preserving the duration of any drained oldest entries in `archived_focus_mins`.
    pub fn push_focus_session(&mut self, session: FocusSession) {
        self.focus_sessions.push(session);
        if self.focus_sessions.len() > MAX_FOCUS_SESSIONS {
            let excess = self.focus_sessions.len() - MAX_FOCUS_SESSIONS;
            let drained_mins: u32 = self
                .focus_sessions
                .drain(0..excess)
                .map(|s| s.duration_mins)
                .fold(0u32, |acc, m| acc.saturating_add(m));
            self.archived_focus_mins = self.archived_focus_mins.saturating_add(drained_mins);
        }
    }
}

fn d_schema() -> u32 {
    1
}
fn d_theme() -> String {
    "ink".to_string()
}

impl Default for Data {
    fn default() -> Self {
        Data {
            schema: CURRENT_SCHEMA,
            theme: "ink".into(),
            next_id: 1,
            tasks: Vec::new(),
            fields: core_fields(),
            disabled: Vec::new(),
            habits: Vec::new(),
            next_habit_id: 1,
            prefs: Prefs::default(),
            projects: Vec::new(),
            focus_sessions: Vec::new(),
            tombstones: BTreeMap::new(),
            archived_focus_mins: 0,
        }
    }
}

pub fn core_fields() -> Vec<FieldDef> {
    vec![
        FieldDef {
            key: "start".into(),
            label: "开始".into(),
            kind: FieldKind::Date,
            options: vec![],
            default: Value::Null,
            source: "core".into(),
            show_in_list: false,
            expr: String::new(),
            hint: String::new(),
        },
        FieldDef {
            key: "due".into(),
            label: "日期".into(),
            kind: FieldKind::Date,
            options: vec![],
            default: Value::Null,
            source: "core".into(),
            show_in_list: true,
            expr: String::new(),
            hint: String::new(),
        },
        FieldDef {
            key: "priority".into(),
            label: "优先级".into(),
            kind: FieldKind::Select,
            options: vec!["低".into(), "中".into(), "高".into()],
            default: Value::Null,
            source: "core".into(),
            show_in_list: true,
            expr: String::new(),
            hint: String::new(),
        },
        FieldDef {
            key: "tags".into(),
            label: "标签".into(),
            kind: FieldKind::MultiSelect,
            options: vec![],
            default: Value::Array(vec![]),
            source: "core".into(),
            show_in_list: true,
            expr: String::new(),
            hint: String::new(),
        },
    ]
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LoadState {
    Fresh,
    Loaded,
    Restored {
        from_bak: String,
        backup: Option<String>,
        detail: String,
    },
    Newer {
        found: u32,
        supported: u32,
    },
    Corrupt {
        backup: Option<String>,
        detail: String,
    },
}

pub fn app_dir() -> PathBuf {
    let base = std::env::var_os("APPDATA")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("TheOther")
}

pub fn exports_dir() -> PathBuf {
    app_dir().join("exports")
}

pub struct Store {
    pub data: Data,
    pub path: PathBuf,
    pub blocked: bool,
    pub load_state: LoadState,
    pub last_error: Option<String>,
    v1_backup_done: bool,
    needs_v5_backup: bool,
}

impl Store {
    pub fn load() -> Self {
        Self::load_at(app_dir().join("store.json"))
    }

    pub fn load_at(path: PathBuf) -> Self {
        let bak_path = path.with_extension("bak");
        if !path.exists() {
            if bak_path.exists() {
                if let Ok(raw) = fs::read_to_string(&bak_path) {
                    if let Ok(mut data) = serde_json::from_str::<Data>(&raw) {
                        if data.schema > CURRENT_SCHEMA {
                            let found = data.schema;
                            return Store {
                                data,
                                path,
                                blocked: true,
                                load_state: LoadState::Newer {
                                    found,
                                    supported: CURRENT_SCHEMA,
                                },
                                last_error: Some("存档版本高于当前程序，已进入只读保护".into()),
                                v1_backup_done: true,
                                needs_v5_backup: false,
                            };
                        }
                        sanitize_data(&mut data);
                        return Store {
                            data,
                            path,
                            blocked: false,
                            load_state: LoadState::Restored {
                                from_bak: bak_path.display().to_string(),
                                backup: None,
                                detail: "主存档缺失，已从 store.bak 恢复".into(),
                            },
                            last_error: None,
                            v1_backup_done: true,
                            needs_v5_backup: false,
                        };
                    }
                }
            }
            let mut data = seed_data();
            sanitize_data(&mut data);
            return Store {
                data,
                path,
                blocked: false,
                load_state: LoadState::Fresh,
                last_error: None,
                v1_backup_done: true,
                needs_v5_backup: false,
            };
        }

        let raw = match fs::read_to_string(&path) {
            Ok(s) => s,
            Err(e) => {
                let mut data = Data::default();
                sanitize_data(&mut data);
                return Store {
                    data,
                    path,
                    blocked: true,
                    load_state: LoadState::Corrupt {
                        backup: None,
                        detail: format!("读取存档失败：{}", e),
                    },
                    last_error: None,
                    v1_backup_done: true,
                    needs_v5_backup: false,
                };
            }
        };

        match serde_json::from_str::<Data>(&raw) {
            Ok(mut data) => {
                let original_schema = data.schema;
                if original_schema > CURRENT_SCHEMA {
                    return Store {
                        data,
                        path,
                        blocked: true,
                        load_state: LoadState::Newer {
                            found: original_schema,
                            supported: CURRENT_SCHEMA,
                        },
                        last_error: Some("存档版本高于当前程序，已进入只读保护".into()),
                        v1_backup_done: true,
                        needs_v5_backup: false,
                    };
                }
                // Sync theme_mode cleanly if migrating from v1
                if !raw.contains("\"theme_mode\"") {
                    data.prefs.theme_mode = if data.theme == "paper" {
                        "light".into()
                    } else {
                        "dark".into()
                    };
                }
                sanitize_data(&mut data);
                let v1_bak = path.with_file_name("store.v1.bak");
                let v5_bak = path.with_file_name("store.v5.bak");
                Store {
                    data,
                    path,
                    blocked: false,
                    load_state: LoadState::Loaded,
                    last_error: None,
                    v1_backup_done: v1_bak.exists(),
                    needs_v5_backup: original_schema < CURRENT_SCHEMA && !v5_bak.exists(),
                }
            }
            Err(err) => {
                let backup = backup_corrupt(&path);
                if bak_path.exists() {
                    if let Ok(bak_raw) = fs::read_to_string(&bak_path) {
                        if let Ok(mut data) = serde_json::from_str::<Data>(&bak_raw) {
                            if data.schema <= CURRENT_SCHEMA {
                                sanitize_data(&mut data);
                                return Store {
                                    data,
                                    path,
                                    blocked: false,
                                    load_state: LoadState::Restored {
                                        from_bak: bak_path.display().to_string(),
                                        backup: backup.map(|p| p.display().to_string()),
                                        detail: format!("主存档损坏（{}），已从备份恢复", err),
                                    },
                                    last_error: None,
                                    v1_backup_done: true,
                                    needs_v5_backup: false,
                                };
                            }
                        }
                    }
                }
                let mut data = Data::default();
                sanitize_data(&mut data);
                Store {
                    data,
                    path,
                    blocked: true,
                    load_state: LoadState::Corrupt {
                        backup: backup.map(|p| p.display().to_string()),
                        detail: format!("解析存档失败：{}", err),
                    },
                    last_error: None,
                    v1_backup_done: true,
                    needs_v5_backup: false,
                }
            }
        }
    }

    pub fn save(&mut self) -> Result<(), String> {
        if self.blocked {
            return Err("当前处于只读保护模式".into());
        }
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{}", e))?;
        }
        // One-time preservation backup of original v1 store.json before first v2 write
        if !self.v1_backup_done && self.path.exists() {
            let v1_bak = self.path.with_file_name("store.v1.bak");
            if !v1_bak.exists() {
                let _ = fs::copy(&self.path, &v1_bak);
            }
            self.v1_backup_done = true;
        }
        // One-time preservation backup of pre-Schema-6 store.json before migrating to Schema 6
        if self.needs_v5_backup && self.path.exists() {
            let v5_bak = self.path.with_file_name("store.v5.bak");
            if !v5_bak.exists() {
                let _ = fs::copy(&self.path, &v5_bak);
            }
            self.needs_v5_backup = false;
        }
        self.data.schema = CURRENT_SCHEMA;
        let json = serde_json::to_string_pretty(&self.data)
            .map_err(|e| format!("序列化失败：{}", e))?;
        let tmp = self.path.with_extension("json.tmp");
        let bak = self.path.with_extension("bak");

        {
            let mut f = fs::File::create(&tmp).map_err(|e| format!("创建临时文件失败：{}", e))?;
            f.write_all(json.as_bytes())
                .map_err(|e| format!("写入失败：{}", e))?;
            f.sync_all().map_err(|e| format!("同步磁盘失败：{}", e))?;
        }

        if self.path.exists() {
            let _ = fs::copy(&self.path, &bak);
        }
        atomic_replace(&tmp, &self.path)?;
        self.last_error = None;
        Ok(())
    }

    pub fn alloc_task_id(&mut self) -> TaskId {
        let max_existing = self.data.tasks.iter().map(|t| t.id).max().unwrap_or(0);
        if self.data.next_id <= max_existing {
            self.data.next_id = max_existing + 1;
        }
        let id = self.data.next_id.max(1);
        self.data.next_id = id + 1;
        id
    }

    pub fn alloc_habit_id(&mut self) -> u64 {
        let max_existing = self.data.habits.iter().map(|h| h.id).max().unwrap_or(0);
        if self.data.next_habit_id <= max_existing {
            self.data.next_habit_id = max_existing + 1;
        }
        let id = self.data.next_habit_id.max(1);
        self.data.next_habit_id = id + 1;
        id
    }

    pub fn next_task_order(&self) -> f64 {
        self.data
            .tasks
            .iter()
            .map(|t| t.order)
            .fold(0.0_f64, f64::max)
            + 1.0
    }

    pub fn next_habit_order(&self) -> f64 {
        self.data
            .habits
            .iter()
            .map(|h| h.order)
            .fold(0.0_f64, f64::max)
            + 1.0
    }

    pub fn rebalance_task_orders(&mut self) {
        self.data.tasks.sort_by(|a, b| {
            a.order
                .partial_cmp(&b.order)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.id.cmp(&b.id))
        });
        for (i, t) in self.data.tasks.iter_mut().enumerate() {
            t.order = (i + 1) as f64;
        }
    }

    pub fn reorder_task(&mut self, id: TaskId, target_order: f64) {
        if let Some(t) = self.data.tasks.iter_mut().find(|x| x.id == id) {
            t.order = target_order;
            t.updated = now_ms();
        }
        // Check if any two orders are closer than ORDER_EPS
        let mut orders: Vec<f64> = self.data.tasks.iter().map(|t| t.order).collect();
        orders.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let tight = orders.windows(2).any(|w| (w[1] - w[0]).abs() < ORDER_EPS);
        if tight {
            self.rebalance_task_orders();
        }
    }

    pub fn reorder_habits(&mut self, ordered_ids: &[u64]) {
        let now = now_ms();
        for (idx, hid) in ordered_ids.iter().enumerate() {
            if let Some(h) = self.data.habits.iter_mut().find(|x| x.id == *hid) {
                let next_order = (idx + 1) as f64;
                if (h.order - next_order).abs() > f64::EPSILON {
                    h.order = next_order;
                    h.updated = now;
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn atomic_replace(src: &Path, dst: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use std::time::Duration;

    const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
    const MOVEFILE_WRITE_THROUGH: u32 = 0x8;
    const ERROR_ACCESS_DENIED: i32 = 5;
    const ERROR_SHARING_VIOLATION: i32 = 32;

    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(
            lp_existing_file_name: *const u16,
            lp_new_file_name: *const u16,
            dw_flags: u32,
        ) -> i32;
    }

    let src_w: Vec<u16> = src
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let dst_w: Vec<u16> = dst
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let mut last_err = None;
    for attempt in 0..3 {
        let ok = unsafe {
            MoveFileExW(
                src_w.as_ptr(),
                dst_w.as_ptr(),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        };
        if ok != 0 {
            return Ok(());
        }
        let err = std::io::Error::last_os_error();
        let code = err.raw_os_error().unwrap_or_default();
        last_err = Some(err);
        if attempt < 2 && matches!(code, ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION) {
            std::thread::sleep(Duration::from_millis(25 * (attempt as u64 + 1)));
            continue;
        }
        break;
    }
    let _ = fs::remove_file(src);
    Err(format!(
        "原子替换存档失败：{}",
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

#[cfg(not(target_os = "windows"))]
fn atomic_replace(src: &Path, dst: &Path) -> Result<(), String> {
    fs::rename(src, dst).map_err(|e| {
        let _ = fs::remove_file(src);
        format!("替换存档失败：{}", e)
    })
}

fn backup_corrupt(path: &Path) -> Option<PathBuf> {
    let stamp = Local::now().format("%Y%m%d-%H%M%S");
    let dst = path.with_file_name(format!("store.corrupt-{}.json", stamp));
    fs::copy(path, &dst).ok().map(|_| dst)
}

pub fn sanitize_data(data: &mut Data) {
    // Ensure core fields exist
    let existing: HashSet<String> = data.fields.iter().map(|f| f.key.clone()).collect();
    for cf in core_fields() {
        if !existing.contains(&cf.key) {
            data.fields.push(cf);
        }
    }

    // Ensure valid IDs
    let max_tid = data.tasks.iter().map(|t| t.id).max().unwrap_or(0);
    if data.next_id <= max_tid {
        data.next_id = max_tid + 1;
    }
    let max_hid = data.habits.iter().map(|h| h.id).max().unwrap_or(0);
    if data.next_habit_id <= max_hid {
        data.next_habit_id = max_hid + 1;
    }

    // Clean task dates, spans, due_time, project refs, and ensure unique non-empty UIDs
    let proj_ids: HashSet<String> = data.projects.iter().map(|p| p.id.clone()).collect();
    let mut seen_uids: HashSet<String> = HashSet::new();
    let mut task_uid_by_id: HashMap<u64, String> = HashMap::new();
    for (idx, t) in data.tasks.iter_mut().enumerate() {
        let clean_uid = t.uid.trim().to_string();
        if clean_uid.is_empty() || !seen_uids.insert(clean_uid.clone()) {
            let fresh = Uuid::new_v4().to_string();
            seen_uids.insert(fresh.clone());
            t.uid = fresh;
        } else if t.uid != clean_uid {
            t.uid = clean_uid;
        }
        task_uid_by_id.insert(t.id, t.uid.clone());
        if t.updated == 0 && t.created > 0 {
            t.updated = t.created;
        }
        if t.order == 0.0 {
            t.order = (idx + 1) as f64;
        }
        let s = parse_date(&t.f_str("start"));
        let d = parse_date(&t.f_str("due"));
        match (s, d) {
            (Some(a), Some(b)) => {
                let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
                if lo == hi {
                    t.fields.remove("start");
                    t.fields.insert("due".into(), Value::String(date_str(hi)));
                } else {
                    t.fields.insert("start".into(), Value::String(date_str(lo)));
                    t.fields.insert("due".into(), Value::String(date_str(hi)));
                }
            }
            (Some(a), None) => {
                t.fields.remove("start");
                t.fields.insert("due".into(), Value::String(date_str(a)));
            }
            (None, Some(b)) => {
                t.fields.remove("start");
                t.fields.insert("due".into(), Value::String(date_str(b)));
            }
            (None, None) => {
                t.fields.remove("start");
                t.fields.remove("due");
            }
        }
        if let Some(ref dt) = t.due_time {
            if parse_hhmm(dt).is_none() {
                t.due_time = None;
            }
        }
        if let Some(ref pid) = t.project_id {
            if !proj_ids.contains(pid) {
                t.project_id = None;
            }
        }
    }

    // Clean habits & ensure unique non-empty UIDs
    let mut habit_uid_by_id: HashMap<u64, String> = HashMap::new();
    for (idx, h) in data.habits.iter_mut().enumerate() {
        let clean_uid = h.uid.trim().to_string();
        if clean_uid.is_empty() || !seen_uids.insert(clean_uid.clone()) {
            let fresh = Uuid::new_v4().to_string();
            seen_uids.insert(fresh.clone());
            h.uid = fresh;
        } else if h.uid != clean_uid {
            h.uid = clean_uid;
        }
        habit_uid_by_id.insert(h.id, h.uid.clone());
        if h.updated == 0 && h.created > 0 {
            h.updated = h.created;
        }
        if h.order == 0.0 {
            h.order = (idx + 1) as f64;
        }
        h.daily_target = h.daily_target.clamp(1, 99);
        h.weekly = h.weekly.min(7);
        h.marks.retain(|m| parse_date(m).is_some());
        h.marks.sort();
        h.marks.dedup();
        h.skips.retain(|m| parse_date(m).is_some());
        h.skips.sort();
        h.skips.dedup();
        h.schedule_days.retain(|d| *d >= 1 && *d <= 7);
        h.schedule_days.sort();
        h.schedule_days.dedup();
        if h.archived && h.ended.as_deref().and_then(parse_date).is_none() {
            h.ended = h.marks.last().cloned().or_else(|| Some(today_str()));
        }
    }

    // Backfill FocusSession.target_uid when missing and target_id resolves
    for sess in &mut data.focus_sessions {
        let needs_backfill = sess
            .target_uid
            .as_deref()
            .map(|u| u.trim().is_empty())
            .unwrap_or(true);
        if needs_backfill {
            sess.target_uid = match (sess.target_kind.as_str(), sess.target_id) {
                ("task", Some(tid)) => task_uid_by_id.get(&tid).cloned(),
                ("habit", Some(hid)) => habit_uid_by_id.get(&hid).cloned(),
                _ => None,
            };
        }
    }

    // Prune tombstones older than 90 days
    let tombstone_cutoff = now_ms().saturating_sub(90 * 86_400_000);
    data.tombstones
        .retain(|k, ts| !k.trim().is_empty() && *ts >= tombstone_cutoff);

    // Normalize prefs
    if !matches!(
        data.prefs.view.as_str(),
        "checkin" | "records" | "list" | "board" | "calendar" | "settings"
    ) {
        data.prefs.view = "checkin".into();
    }
    if data.prefs.reminder_hour > 23 {
        data.prefs.reminder_hour = 21;
    }
    if data.prefs.reminder_min > 59 {
        data.prefs.reminder_min = 30;
    }
    if data.prefs.focus_default_mins == 0 || data.prefs.focus_default_mins > 180 {
        data.prefs.focus_default_mins = 25;
    }
    data.schema = CURRENT_SCHEMA;
}

fn seed_data() -> Data {
    Data::default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multiday_repeat_preserves_span_without_drift() {
        let mut t = Task::new(1, "Sprint Review", 1.0);
        let mon = NaiveDate::from_ymd_opt(2026, 12, 7).unwrap();
        let wed = NaiveDate::from_ymd_opt(2026, 12, 9).unwrap();
        t.repeat = Some(RepeatRule::Weekly);
        t.set_span(Some((mon, wed)));

        let next = t.spawn_next_occurrence(2, 2.0).unwrap();
        assert_eq!(
            next.span(),
            Some((
                NaiveDate::from_ymd_opt(2026, 12, 14).unwrap(),
                NaiveDate::from_ymd_opt(2026, 12, 16).unwrap()
            ))
        );
    }

    #[test]
    fn monthly_31st_does_not_drift_after_february() {
        let mut t = Task::new(1, "Pay Rent", 1.0);
        let jan31 = NaiveDate::from_ymd_opt(2026, 1, 31).unwrap();
        t.repeat = Some(RepeatRule::Monthly);
        t.set_span(Some((jan31, jan31)));

        let feb = t.spawn_next_occurrence(2, 2.0).unwrap();
        assert_eq!(feb.span(), Some((NaiveDate::from_ymd_opt(2026, 2, 28).unwrap(), NaiveDate::from_ymd_opt(2026, 2, 28).unwrap())));
        let mar = feb.spawn_next_occurrence(3, 3.0).unwrap();
        assert_eq!(mar.span(), Some((NaiveDate::from_ymd_opt(2026, 3, 31).unwrap(), NaiveDate::from_ymd_opt(2026, 3, 31).unwrap())));
    }

    #[test]
    fn scheduled_habit_rest_days_preserve_streak() {
        let mut h = Habit::new(1, "Gym", 1.0);
        h.schedule_days = vec![1, 3, 5]; // Mon, Wed, Fri
        let mon = NaiveDate::from_ymd_opt(2026, 12, 7).unwrap();
        let wed = NaiveDate::from_ymd_opt(2026, 12, 9).unwrap();
        let fri = NaiveDate::from_ymd_opt(2026, 12, 11).unwrap();
        let sat = NaiveDate::from_ymd_opt(2026, 12, 12).unwrap();
        h.toggle_day(mon);
        h.toggle_day(wed);
        h.toggle_day(fri);
        assert_eq!(h.streak(fri), 3);
        assert_eq!(h.streak(sat), 3);
        assert_eq!(h.best_streak(), 3);
    }

    #[test]
    fn changing_daily_target_reconciles_today_without_inflating_history() {
        let mut h = Habit::new(1, "Water", 1.0);
        let yesterday = today() - Days::new(1);
        h.toggle_day(yesterday); // daily_target = 1 -> marks has yesterday, counts[yesterday] = 1
        h.set_daily_target(4);
        assert_eq!(h.count_on(yesterday), 1); // NOT inflated to 4!
        h.step_count(today(), 2);
        assert!(!h.hit(today()));
        h.set_daily_target(2);
        assert!(h.hit(today())); // reconciled immediately!
    }

    #[test]
    fn legacy_v5_migrates_to_schema_6_and_creates_v5_backup() {
        let dir = std::env::temp_dir().join(format!("theother-test-v5-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let store_path = dir.join("store.json");

        let legacy_json = serde_json::json!({
            "schema": 5,
            "theme": "ink",
            "next_id": 2,
            "tasks": [
                {
                    "id": 1,
                    "title": "Legacy Task",
                    "notes": "",
                    "done": false,
                    "created": 1700000000000i64,
                    "updated": 1700000000000i64,
                    "order": 1.0
                }
            ],
            "habits": [
                {
                    "id": 10,
                    "name": "Morning Run",
                    "marks": ["2026-12-01"],
                    "created": 1700000000000i64,
                    "order": 1.0
                }
            ],
            "next_habit_id": 11,
            "focus_sessions": [
                {
                    "id": "sess-1",
                    "started_at": 1700000000000i64,
                    "ended_at": 1700001500000i64,
                    "duration_mins": 25,
                    "mode": "countdown",
                    "target_kind": "task",
                    "target_id": 1,
                    "target_title": "Legacy Task"
                }
            ]
        });
        fs::write(
            &store_path,
            serde_json::to_string_pretty(&legacy_json).unwrap(),
        )
        .unwrap();

        let mut store = Store::load_at(store_path.clone());
        assert_eq!(store.load_state, LoadState::Loaded);
        assert_eq!(store.data.schema, CURRENT_SCHEMA);
        assert!(!store.data.tasks[0].uid.is_empty());
        assert!(!store.data.habits[0].uid.is_empty());
        assert_eq!(
            store.data.focus_sessions[0].target_uid.as_deref(),
            Some(store.data.tasks[0].uid.as_str())
        );

        store.save().unwrap();
        let v5_bak = dir.join("store.v5.bak");
        assert!(v5_bak.exists(), "store.v5.bak should be created on first Schema 6 save");
        let bak_val: Value =
            serde_json::from_str(&fs::read_to_string(&v5_bak).unwrap()).unwrap();
        assert_eq!(bak_val["schema"].as_u64(), Some(5));

        let saved_val: Value =
            serde_json::from_str(&fs::read_to_string(&store_path).unwrap()).unwrap();
        assert_eq!(saved_val["schema"].as_u64(), Some(6));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_state_newer_reports_exact_found_schema() {
        let dir = std::env::temp_dir().join(format!("theother-test-newer-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let store_path = dir.join("store.json");
        fs::write(&store_path, r#"{"schema": 99, "tasks": [], "habits": []}"#).unwrap();

        let store = Store::load_at(store_path);
        assert!(store.blocked);
        assert_eq!(
            store.load_state,
            LoadState::Newer {
                found: 99,
                supported: CURRENT_SCHEMA
            }
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn archived_focus_mins_accumulates_when_sessions_exceed_2000() {
        let mut data = Data::default();
        for i in 0..2005u32 {
            data.push_focus_session(FocusSession {
                id: format!("s-{}", i),
                started_at: 1000 + i as i64,
                ended_at: 2000 + i as i64,
                duration_mins: (i % 10) + 1, // first 5 have mins: 1, 2, 3, 4, 5 -> sum 15
                mode: "countdown".into(),
                target_kind: "free".into(),
                target_id: None,
                target_uid: None,
                target_title: "自由专注".into(),
            });
        }
        assert_eq!(data.focus_sessions.len(), MAX_FOCUS_SESSIONS);
        assert_eq!(data.archived_focus_mins, 1 + 2 + 3 + 4 + 5);
        assert_eq!(data.focus_sessions[0].id, "s-5");
    }

    #[test]
    fn sanitize_prunes_tombstones_older_than_90_days() {
        let mut data = Data::default();
        let now = now_ms();
        data.tombstones
            .insert("recent-uid".into(), now - 10 * 86_400_000);
        data.tombstones
            .insert("expired-uid".into(), now - 91 * 86_400_000);
        sanitize_data(&mut data);
        assert!(data.tombstones.contains_key("recent-uid"));
        assert!(!data.tombstones.contains_key("expired-uid"));
    }
}
