//! Full-coverage snapshot Undo/Redo stack (50 steps).
//! Every single mutation (edits, drags, Kanban restage, calendar reschedule, recurrence,
//! check-ins, imports, deletes) is 100% losslessly undoable and redoable.

use serde::Serialize;

use crate::model::{Data, FocusSession, Habit, Project, Task};

const MAX_HISTORY: usize = 50;

#[derive(Clone, Debug)]
pub struct Snapshot {
    pub tasks: Vec<Task>,
    pub habits: Vec<Habit>,
    pub projects: Vec<Project>,
    pub focus_sessions: Vec<FocusSession>,
    pub next_id: u64,
    pub next_habit_id: u64,
}

impl Snapshot {
    pub fn from_data(d: &Data) -> Self {
        Snapshot {
            tasks: d.tasks.clone(),
            habits: d.habits.clone(),
            projects: d.projects.clone(),
            focus_sessions: d.focus_sessions.clone(),
            next_id: d.next_id,
            next_habit_id: d.next_habit_id,
        }
    }

    pub fn apply_to(&self, d: &mut Data) {
        d.tasks = self.tasks.clone();
        d.habits = self.habits.clone();
        d.projects = self.projects.clone();
        d.focus_sessions = self.focus_sessions.clone();
        d.next_id = self.next_id;
        d.next_habit_id = self.next_habit_id;
    }
}

#[derive(Clone, Debug)]
struct Entry {
    label: String,
    snapshot: Snapshot,
}

#[derive(Clone, Debug, Serialize)]
pub struct HistoryStatus {
    pub can_undo: bool,
    pub can_redo: bool,
    pub undo_label: Option<String>,
    pub redo_label: Option<String>,
}

#[derive(Default)]
pub struct History {
    undo_stack: Vec<Entry>,
    redo_stack: Vec<Entry>,
}

impl History {
    pub fn push(&mut self, label: impl Into<String>, before: Snapshot) {
        self.undo_stack.push(Entry {
            label: label.into(),
            snapshot: before,
        });
        if self.undo_stack.len() > MAX_HISTORY {
            self.undo_stack.remove(0);
        }
        self.redo_stack.clear();
    }

    pub fn undo(&mut self, data: &mut Data) -> Option<String> {
        let entry = self.undo_stack.pop()?;
        let current = Snapshot::from_data(data);
        entry.snapshot.apply_to(data);
        self.redo_stack.push(Entry {
            label: entry.label.clone(),
            snapshot: current,
        });
        Some(entry.label)
    }

    pub fn redo(&mut self, data: &mut Data) -> Option<String> {
        let entry = self.redo_stack.pop()?;
        let current = Snapshot::from_data(data);
        entry.snapshot.apply_to(data);
        self.undo_stack.push(Entry {
            label: entry.label.clone(),
            snapshot: current,
        });
        Some(entry.label)
    }

    pub fn status(&self) -> HistoryStatus {
        HistoryStatus {
            can_undo: !self.undo_stack.is_empty(),
            can_redo: !self.redo_stack.is_empty(),
            undo_label: self.undo_stack.last().map(|e| e.label.clone()),
            redo_label: self.redo_stack.last().map(|e| e.label.clone()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Task;

    #[test]
    fn undo_and_redo_roundtrip() {
        let mut data = Data::default();
        let mut hist = History::default();

        let snap = Snapshot::from_data(&data);
        data.tasks.push(Task::new(1, "First", 1.0));
        hist.push("新建任务", snap);

        assert!(hist.status().can_undo);
        assert_eq!(data.tasks.len(), 1);

        let undone = hist.undo(&mut data);
        assert_eq!(undone.as_deref(), Some("新建任务"));
        assert!(data.tasks.is_empty());
        assert!(hist.status().can_redo);

        let redone = hist.redo(&mut data);
        assert_eq!(redone.as_deref(), Some("新建任务"));
        assert_eq!(data.tasks.len(), 1);
    }
}
