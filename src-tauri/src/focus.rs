//! True background Focus Timer + Daily Habit & Task Due-Time Reminder scheduler.
//! Uses a single Condition Variable worker thread (0% idle CPU, works accurately even
//! when minimized to the Windows system tray).

use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use chrono::{Local, Timelike};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;
use uuid::Uuid;

use crate::model::{date_str, now_ms, parse_hhmm, today, today_str, FocusSession, Store};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FocusMode {
    Countdown,
    Stopwatch,
    Break,
}

impl FocusMode {
    pub fn parse(s: &str) -> Self {
        match s {
            "stopwatch" => FocusMode::Stopwatch,
            "break" => FocusMode::Break,
            _ => FocusMode::Countdown,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            FocusMode::Countdown => "countdown",
            FocusMode::Stopwatch => "stopwatch",
            FocusMode::Break => "break",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FocusPhase {
    Idle,
    Running,
    Paused,
    Finished,
}

#[derive(Clone, Debug, Serialize)]
pub struct FocusTarget {
    /// "free" | "task" | "habit"
    pub kind: String,
    pub id: Option<u64>,
    pub title: String,
}

impl Default for FocusTarget {
    fn default() -> Self {
        FocusTarget {
            kind: "free".into(),
            id: None,
            title: "自由专注".into(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct FocusSnapshot {
    pub phase: FocusPhase,
    pub mode: FocusMode,
    pub total_secs: u64,
    pub elapsed_secs: u64,
    pub remaining_secs: u64,
    pub target: FocusTarget,
    pub last_completed_mins: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct FocusCompletedEvent {
    pub session: FocusSession,
    pub auto_checked_habit: bool,
}

struct FocusInner {
    phase: FocusPhase,
    mode: FocusMode,
    total_secs: u64,
    accumulated_secs: u64,
    started_instant: Option<Instant>,
    session_started_ms: i64,
    target: FocusTarget,
    last_completed_mins: u32,
    last_daily_reminded: Option<String>,
    shutdown: bool,
}

impl Default for FocusInner {
    fn default() -> Self {
        FocusInner {
            phase: FocusPhase::Idle,
            mode: FocusMode::Countdown,
            total_secs: 25 * 60,
            accumulated_secs: 0,
            started_instant: None,
            session_started_ms: 0,
            target: FocusTarget::default(),
            last_completed_mins: 0,
            last_daily_reminded: None,
            shutdown: false,
        }
    }
}

impl FocusInner {
    fn elapsed_secs(&self) -> u64 {
        let live = match (self.phase.clone(), self.started_instant) {
            (FocusPhase::Running, Some(t0)) => t0.elapsed().as_secs(),
            _ => 0,
        };
        self.accumulated_secs.saturating_add(live)
    }

    fn snapshot(&self) -> FocusSnapshot {
        let elapsed = self.elapsed_secs();
        let remaining = match self.mode {
            FocusMode::Stopwatch => 0,
            FocusMode::Countdown | FocusMode::Break => self.total_secs.saturating_sub(elapsed),
        };
        FocusSnapshot {
            phase: self.phase.clone(),
            mode: self.mode.clone(),
            total_secs: self.total_secs,
            elapsed_secs: elapsed,
            remaining_secs: remaining,
            target: self.target.clone(),
            last_completed_mins: self.last_completed_mins,
        }
    }
}

pub struct BackgroundEngine {
    inner: Mutex<FocusInner>,
    cv: Condvar,
}

impl BackgroundEngine {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(FocusInner::default()),
            cv: Condvar::new(),
        })
    }

    pub fn snapshot(&self) -> FocusSnapshot {
        self.inner.lock().unwrap().snapshot()
    }

    pub fn start(
        &self,
        mode: FocusMode,
        duration_mins: u32,
        target: FocusTarget,
    ) -> FocusSnapshot {
        let mut st = self.inner.lock().unwrap();
        let secs = (duration_mins.clamp(1, 240) as u64) * 60;
        st.mode = mode;
        st.total_secs = secs;
        st.accumulated_secs = 0;
        st.started_instant = Some(Instant::now());
        st.session_started_ms = now_ms();
        st.target = target;
        st.phase = FocusPhase::Running;
        st.last_completed_mins = 0;
        let snap = st.snapshot();
        self.cv.notify_all();
        snap
    }

    pub fn pause(&self) -> FocusSnapshot {
        let mut st = self.inner.lock().unwrap();
        if st.phase == FocusPhase::Running {
            if let Some(t0) = st.started_instant.take() {
                st.accumulated_secs = st.accumulated_secs.saturating_add(t0.elapsed().as_secs());
            }
            st.phase = FocusPhase::Paused;
        }
        let snap = st.snapshot();
        self.cv.notify_all();
        snap
    }

    pub fn resume(&self) -> FocusSnapshot {
        let mut st = self.inner.lock().unwrap();
        if st.phase == FocusPhase::Paused {
            st.started_instant = Some(Instant::now());
            st.phase = FocusPhase::Running;
        }
        let snap = st.snapshot();
        self.cv.notify_all();
        snap
    }

    pub fn toggle_pause(&self) -> FocusSnapshot {
        let phase = self.inner.lock().unwrap().phase.clone();
        match phase {
            FocusPhase::Running => self.pause(),
            FocusPhase::Paused => self.resume(),
            _ => self.snapshot(),
        }
    }

    pub fn set_target(&self, target: FocusTarget) -> FocusSnapshot {
        let mut st = self.inner.lock().unwrap();
        st.target = target;
        st.snapshot()
    }

    pub fn cancel(&self) -> FocusSnapshot {
        let mut st = self.inner.lock().unwrap();
        st.phase = FocusPhase::Idle;
        st.accumulated_secs = 0;
        st.started_instant = None;
        st.last_completed_mins = 0;
        let snap = st.snapshot();
        self.cv.notify_all();
        snap
    }

    pub fn dismiss_finished(&self) -> FocusSnapshot {
        let mut st = self.inner.lock().unwrap();
        if st.phase == FocusPhase::Finished {
            st.phase = FocusPhase::Idle;
            st.accumulated_secs = 0;
            st.started_instant = None;
        }
        st.snapshot()
    }

    /// Manually completes a running/paused focus session early.
    pub fn complete_early(
        &self,
        store: &Arc<Mutex<Store>>,
        app: &AppHandle,
    ) -> (FocusSnapshot, Option<FocusCompletedEvent>) {
        let (should_finalize, elapsed, mode, target, started_ms) = {
            let mut st = self.inner.lock().unwrap();
            if !matches!(st.phase, FocusPhase::Running | FocusPhase::Paused) {
                return (st.snapshot(), None);
            }
            let el = st.elapsed_secs();
            st.accumulated_secs = el;
            st.started_instant = None;
            st.phase = FocusPhase::Finished;
            let mins = ((el + 30) / 60) as u32;
            let logged_mins = if el >= 60 { mins.max(1) } else { 0 };
            st.last_completed_mins = logged_mins;
            (
                true,
                el,
                st.mode.clone(),
                st.target.clone(),
                st.session_started_ms,
            )
        };
        if !should_finalize {
            return (self.snapshot(), None);
        }
        let ev = finalize_session(store, app, elapsed, &mode, &target, started_ms, false);
        let snap = self.snapshot();
        let _ = app.emit("focus:state", &snap);
        self.cv.notify_all();
        (snap, ev)
    }

    pub fn spawn_worker(
        engine: Arc<Self>,
        store: Arc<Mutex<Store>>,
        app: AppHandle,
    ) {
        std::thread::spawn(move || {
            let mut last_reminder_check = Instant::now() - Duration::from_secs(60);
            loop {
                let (is_running, finished_info, snap_to_emit) = {
                    let st = engine.inner.lock().unwrap();
                    if st.shutdown {
                        break;
                    }
                    let wait_dur = if st.phase == FocusPhase::Running {
                        Duration::from_secs(1)
                    } else {
                        Duration::from_secs(15)
                    };
                    let (mut st, _) = engine.cv.wait_timeout(st, wait_dur).unwrap();
                    if st.shutdown {
                        break;
                    }

                    if st.phase == FocusPhase::Running {
                        let el = st.elapsed_secs();
                        let reached_end = matches!(st.mode, FocusMode::Countdown | FocusMode::Break)
                            && el >= st.total_secs;
                        if reached_end {
                            st.accumulated_secs = st.total_secs;
                            st.started_instant = None;
                            st.phase = FocusPhase::Finished;
                            let mins = (st.total_secs / 60) as u32;
                            st.last_completed_mins = mins;
                            let info = (
                                st.total_secs,
                                st.mode.clone(),
                                st.target.clone(),
                                st.session_started_ms,
                            );
                            (false, Some(info), Some(st.snapshot()))
                        } else {
                            (true, None, Some(st.snapshot()))
                        }
                    } else {
                        (false, None, None)
                    }
                };

                if let Some((el, mode, target, started_ms)) = finished_info {
                    finalize_session(&store, &app, el, &mode, &target, started_ms, true);
                    if let Some(snap) = snap_to_emit {
                        let _ = app.emit("focus:state", &snap);
                    }
                } else if is_running {
                    if let Some(snap) = snap_to_emit {
                        let _ = app.emit("focus:state", &snap);
                    }
                }

                // Periodic reminder check every >= 15s (works even when hidden to tray!)
                if last_reminder_check.elapsed() >= Duration::from_secs(15) {
                    last_reminder_check = Instant::now();
                    check_reminders(&engine, &store, &app);
                }
            }
        });
    }
}

fn finalize_session(
    store: &Arc<Mutex<Store>>,
    app: &AppHandle,
    elapsed_secs: u64,
    mode: &FocusMode,
    target: &FocusTarget,
    started_ms: i64,
    notify_os: bool,
) -> Option<FocusCompletedEvent> {
    let mins = if elapsed_secs >= 60 {
        ((elapsed_secs + 30) / 60).max(1) as u32
    } else {
        0
    };

    let mut session = FocusSession {
        id: Uuid::new_v4().to_string(),
        started_at: started_ms,
        ended_at: now_ms(),
        duration_mins: mins,
        mode: mode.as_str().into(),
        target_kind: target.kind.clone(),
        target_id: target.id,
        target_uid: None,
        target_title: target.title.clone(),
    };

    let mut auto_checked_habit = false;

    // Persist non-break sessions with >= 1 minute elapsed
    if *mode != FocusMode::Break && mins >= 1 {
        if let Ok(mut s) = store.lock() {
            let d = today();
            match (target.kind.as_str(), target.id) {
                ("habit", Some(hid)) => {
                    if let Some(h) = s.data.habits.iter_mut().find(|x| x.id == hid) {
                        session.target_uid = Some(h.uid.clone());
                        h.add_focus_mins(d, mins);
                        if !h.hit(d) {
                            h.step_count(d, 1);
                            auto_checked_habit = true;
                        }
                        h.updated = now_ms();
                    }
                }
                ("task", Some(tid)) => {
                    if let Some(t) = s.data.tasks.iter_mut().find(|x| x.id == tid) {
                        session.target_uid = Some(t.uid.clone());
                        t.focus_mins = t.focus_mins.saturating_add(mins);
                        t.updated = now_ms();
                    }
                }
                _ => {}
            }
            // Cap stored sessions to latest 2000 while preserving drained duration in archived_focus_mins
            s.data.push_focus_session(session.clone());
            if let Err(e) = s.save() {
                s.last_error = Some(e);
            }
        }
        let _ = app.emit("store:updated", ());
    }

    if notify_os {
        let (title, body) = match mode {
            FocusMode::Break => (
                "短休结束",
                "休息好了，准备开始下一轮专注吧。".to_string(),
            ),
            _ => (
                "专注完成",
                format!("已完成 {} 分钟「{}」", mins.max(1), target.title),
            ),
        };
        let _ = app.notification().builder().title(title).body(body).show();
    }

    let ev = FocusCompletedEvent {
        session,
        auto_checked_habit,
    };
    let _ = app.emit("focus:completed", &ev);
    Some(ev)
}

fn check_reminders(
    engine: &Arc<BackgroundEngine>,
    store: &Arc<Mutex<Store>>,
    app: &AppHandle,
) {
    let now = Local::now();
    let cur_h = now.hour() as u8;
    let cur_m = now.minute() as u8;
    let t_str = today_str();
    let d_today = today();

    // 1. Daily habit reminder
    let daily_due = {
        let st = engine.inner.lock().unwrap();
        st.last_daily_reminded.as_deref() != Some(t_str.as_str())
    };

    let mut notifications: Vec<(String, String)> = Vec::new();
    let mut store_changed = false;

    if let Ok(mut s) = store.lock() {
        let p = &s.data.prefs;
        if daily_due
            && p.reminder_enabled
            && (cur_h > p.reminder_hour || (cur_h == p.reminder_hour && cur_m >= p.reminder_min))
        {
            let pending: Vec<String> = s
                .data
                .habits
                .iter()
                .filter(|h| !h.archived && h.is_scheduled(d_today) && !h.is_skipped(d_today) && !h.hit(d_today))
                .map(|h| h.name.clone())
                .collect();
            if !pending.is_empty() {
                let preview = if pending.len() <= 3 {
                    pending.join("、")
                } else {
                    format!("{} 等 {} 项", pending[..3].join("、"), pending.len())
                };
                notifications.push((
                    "今日习惯尚未完成".into(),
                    format!("还有 {} 项待打卡：{}", pending.len(), preview),
                ));
            }
            if let Ok(mut st) = engine.inner.lock() {
                st.last_daily_reminded = Some(t_str.clone());
            }
        }

        // 2. Task due-time reminders
        if s.data.prefs.task_reminders_enabled {
            let now_mins = cur_h as u32 * 60 + cur_m as u32;
            for task in &mut s.data.tasks {
                if task.done {
                    continue;
                }
                if task.reminded_date.as_deref() == Some(t_str.as_str()) {
                    continue;
                }
                let due_today = task
                    .span()
                    .map(|(_, e)| date_str(e) == t_str)
                    .unwrap_or(false);
                if !due_today {
                    continue;
                }
                if let Some(ref dt) = task.due_time {
                    if let Some((th, tm)) = parse_hhmm(dt) {
                        let target_mins = th * 60 + tm;
                        // Fire if within [target_mins, target_mins + 30] so we don't spam hours-old reminders
                        if now_mins >= target_mins && now_mins <= target_mins + 30 {
                            notifications.push((
                                format!("任务提醒 ({})", dt),
                                task.title.clone(),
                            ));
                            task.reminded_date = Some(t_str.clone());
                            store_changed = true;
                        }
                    }
                }
            }
            if store_changed {
                if let Err(e) = s.save() {
                    s.last_error = Some(e);
                }
            }
        }
    }

    for (title, body) in notifications {
        let _ = app.notification().builder().title(title).body(body).show();
    }
    if store_changed {
        let _ = app.emit("store:updated", ());
    }
}
