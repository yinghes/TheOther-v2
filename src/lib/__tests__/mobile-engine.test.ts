import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import goldenStoreRaw from '../../../tests/fixtures/golden-store.json';
import type { StoreData } from '../types';

vi.mock('@capacitor/core', () => ({
  registerPlugin: vi.fn(() => ({})),
}));

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

async function loadFreshEngine() {
  vi.resetModules();
  return import('../mobile-engine');
}

describe('mobile-engine', () => {
  let memStorage: Storage;

  beforeEach(() => {
    memStorage = createMemoryStorage();
    // Simulate a v2.0.1+ environment where one-time v2.0.0 demo preset cleanup already ran
    memStorage.setItem('theother_v2_preset_cleanup_v1', '1');
    vi.stubGlobal('localStorage', memStorage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('Schema 5 -> Schema 6 migration (golden-store.json)', () => {
    it('migrates golden-store.json on load, bumps schema to 6, and backfills unique UUID v4 uids', async () => {
      const rawFixture = goldenStoreRaw as unknown as StoreData;
      expect(rawFixture.schema).toBe(5);
      expect(rawFixture.tasks.every((t) => !t.uid)).toBe(true);
      expect(rawFixture.habits.every((h) => !h.uid)).toBe(true);

      memStorage.setItem('theother_v2_store_v1', JSON.stringify(rawFixture));
      const { CURRENT_SCHEMA, mobileEngine } = await loadFreshEngine();
      await mobileEngine.init();

      const payload = mobileEngine.getState();
      expect(payload.load_state).toEqual({ kind: 'loaded' });
      expect(payload.data.schema).toBe(6);
      expect(payload.data.schema).toBe(CURRENT_SCHEMA);
      expect(payload.data.tombstones).toEqual({});
      expect(payload.data.archived_focus_mins).toBe(0);

      expect(payload.data.tasks).toHaveLength(5);
      expect(payload.data.habits).toHaveLength(4);
      expect(payload.data.projects).toHaveLength(3);
      expect(payload.data.focus_sessions).toHaveLength(3);

      const allUids = new Set<string>();
      for (const t of payload.data.tasks) {
        expect(t.uid).toMatch(UUID_V4_RE);
        allUids.add(t.uid!);
      }
      for (const h of payload.data.habits) {
        expect(h.uid).toMatch(UUID_V4_RE);
        allUids.add(h.uid!);
      }
      expect(allUids.size).toBe(payload.data.tasks.length + payload.data.habits.length);
    });

    it('also migrates golden-store.json cleanly via replace import without losing entities', async () => {
      const { mobileEngine } = await loadFreshEngine();
      const [res, summary] = mobileEngine.importJsonText(
        JSON.stringify(goldenStoreRaw),
        'replace'
      );

      expect(res.state.data.schema).toBe(6);
      expect(summary).toEqual({
        added_tasks: 5,
        added_habits: 4,
        merged_habits: 0,
        added_projects: 3,
        added_sessions: 3,
      });
      expect(res.state.data.tasks.every((t) => UUID_V4_RE.test(t.uid ?? ''))).toBe(true);
      expect(res.state.data.habits.every((h) => UUID_V4_RE.test(h.uid ?? ''))).toBe(true);
    });
  });

  describe('High-schema protection (schema: 99)', () => {
    it('rejects schema: 99 backups in both merge and replace import modes', async () => {
      const { mobileEngine } = await loadFreshEngine();
      mobileEngine.createTask({ title: '保留本地任务' });
      const beforeTasks = mobileEngine.getState().data.tasks;

      const futureBackup = JSON.stringify({
        ...structuredClone(goldenStoreRaw),
        schema: 99,
      });

      expect(() => mobileEngine.importJsonText(futureBackup, 'merge')).toThrow(/Schema 99/);
      expect(() => mobileEngine.importJsonText(futureBackup, 'replace')).toThrow(/Schema 99/);
      expect(mobileEngine.getState().data.tasks).toEqual(beforeTasks);
    });

    it('enters read-only protection when loading a schema: 99 store from storage', async () => {
      const futureStore = {
        ...structuredClone(goldenStoreRaw),
        schema: 99,
      };
      memStorage.setItem('theother_v2_store_v1', JSON.stringify(futureStore));

      const { mobileEngine } = await loadFreshEngine();
      const state = mobileEngine.getState();
      expect(state.load_state).toEqual({ kind: 'newer', found: 99, supported: 6 });
      expect(() => mobileEngine.createTask({ title: '禁止写入' })).toThrow(/只读保护/);
    });
  });

  describe('Schema 6 bidirectional merge & tombstone parity', () => {
    it('completing a task on one side and merging updates in-place without creating duplicates', async () => {
      const { mobileEngine } = await loadFreshEngine();
      mobileEngine.createTask({ title: '提交版本发布检查清单', priority: '高' });

      const deviceA = mobileEngine.getState().data;
      const origTask = deviceA.tasks[0];
      expect(origTask.done).toBe(false);

      // Device B starts from the same synced state and completes the task at a newer timestamp
      const deviceB = structuredClone(deviceA);
      deviceB.tasks[0].done = true;
      deviceB.tasks[0].updated = origTask.updated + 5000;
      deviceB.tasks[0].completed = deviceB.tasks[0].updated;

      const [res, summary] = mobileEngine.importJsonText(JSON.stringify(deviceB), 'merge');
      expect(summary.added_tasks).toBe(0);
      expect(res.state.data.tasks).toHaveLength(1);
      expect(res.state.data.tasks[0].id).toBe(origTask.id);
      expect(res.state.data.tasks[0].uid).toBe(origTask.uid);
      expect(res.state.data.tasks[0].done).toBe(true);

      // Merging an older uncompleted snapshot must not revert the newer completion
      const staleDevice = structuredClone(deviceA);
      staleDevice.tasks[0].done = false;
      staleDevice.tasks[0].updated = origTask.updated;
      const [afterStale] = mobileEngine.importJsonText(JSON.stringify(staleDevice), 'merge');
      expect(afterStale.state.data.tasks).toHaveLength(1);
      expect(afterStale.state.data.tasks[0].done).toBe(true);
    });

    it('renaming a habit with the same uid merges logs instead of splitting into two habits', async () => {
      const { mobileEngine } = await loadFreshEngine();
      mobileEngine.createHabit({ name: '晨跑', daily_target: 1 });
      const habitId = mobileEngine.getState().data.habits[0].id;
      mobileEngine.toggleHabitDay(habitId, '2026-03-15');

      const deviceA = mobileEngine.getState().data;
      const origHabit = deviceA.habits[0];

      const deviceB = structuredClone(deviceA);
      deviceB.habits[0].name = '晨跑 5 公里';
      deviceB.habits[0].marks = ['2026-03-16'];
      deviceB.habits[0].counts = { '2026-03-16': 1 };
      deviceB.habits[0].focus_mins = { '2026-03-16': 30 };
      deviceB.habits[0].updated = (origHabit.updated ?? 0) + 5000;

      const [res, summary] = mobileEngine.importJsonText(JSON.stringify(deviceB), 'merge');
      expect(summary.added_habits).toBe(0);
      expect(summary.merged_habits).toBe(1);
      expect(res.state.data.habits).toHaveLength(1);

      const merged = res.state.data.habits[0];
      expect(merged.uid).toBe(origHabit.uid);
      expect(merged.name).toBe('晨跑 5 公里');
      expect(merged.marks).toEqual(['2026-03-15', '2026-03-16']);
      expect(merged.focus_mins['2026-03-16']).toBe(30);
    });

    it('deleting task, habit, and project writes tombstones and prevents resurrection on merge', async () => {
      const { mobileEngine } = await loadFreshEngine();
      mobileEngine.createProject('研发清单', '#7C6FF7');
      const projectId = mobileEngine.getState().data.projects[0].id;
      mobileEngine.createTask({ title: '待删除任务', project_id: projectId });
      mobileEngine.createHabit({ name: '待删除习惯' });

      const beforeDelete = mobileEngine.getState().data;
      const task = beforeDelete.tasks[0];
      const habit = beforeDelete.habits[0];

      // Make incoming entity timestamps strictly older than deletion time
      const staleBackup = structuredClone(beforeDelete);
      staleBackup.tasks[0].updated -= 10_000;
      staleBackup.habits[0].updated = (staleBackup.habits[0].updated ?? Date.now()) - 10_000;
      staleBackup.projects[0].updated = (staleBackup.projects[0].updated ?? Date.now()) - 10_000;

      mobileEngine.deleteTask(task.id);
      mobileEngine.deleteHabit(habit.id);
      mobileEngine.deleteProject(projectId);

      const afterDelete = mobileEngine.getState().data;
      expect(afterDelete.tombstones?.[task.uid!]).toBeGreaterThan(staleBackup.tasks[0].updated);
      expect(afterDelete.tombstones?.[habit.uid!]).toBeGreaterThan(staleBackup.habits[0].updated!);
      expect(afterDelete.tombstones?.[projectId]).toBeGreaterThan(staleBackup.projects[0].updated!);

      const [res, summary] = mobileEngine.importJsonText(JSON.stringify(staleBackup), 'merge');
      expect(summary.added_tasks).toBe(0);
      expect(summary.added_habits).toBe(0);
      expect(summary.added_projects).toBe(0);
      expect(res.state.data.tasks).toHaveLength(0);
      expect(res.state.data.habits).toHaveLength(0);
      expect(res.state.data.projects).toHaveLength(0);
    });

    it('incoming tombstones prune stale local task, habit, and project (and detach orphaned task project_id)', async () => {
      const { createSeedStore, mergeStoreData, sanitizeStore } = await loadFreshEngine();

      const now = Date.now();
      const local = createSeedStore();
      local.projects.push({
        id: 'proj-obsolete',
        name: '旧项目',
        color: '#34D399',
        order: 1,
        updated: now - 20_000,
      });
      local.tasks.push(
        {
          id: 1,
          uid: '11111111-1111-4111-8111-111111111111',
          title: '将被墓碑清理的任务',
          notes: '',
          done: false,
          created: now - 20_000,
          updated: now - 20_000,
          completed: null,
          order: 1,
          fields: {},
          subtasks: [],
          repeat: null,
          project_id: 'proj-obsolete',
          focus_mins: 0,
        },
        {
          id: 2,
          uid: '22222222-2222-4222-8222-222222222222',
          title: '保留但归属项目被删的任务',
          notes: '',
          done: false,
          created: now - 20_000,
          updated: now - 20_000,
          completed: null,
          order: 2,
          fields: {},
          subtasks: [],
          repeat: null,
          project_id: 'proj-obsolete',
          focus_mins: 0,
        }
      );
      local.habits.push({
        id: 1,
        uid: '33333333-3333-4333-8333-333333333333',
        name: '将被墓碑清理的习惯',
        marks: ['2026-03-16'],
        created: now - 20_000,
        updated: now - 20_000,
        archived: false,
        ended: null,
        order: 1,
        weekly: 0,
        daily_target: 1,
        counts: {},
        notes: {},
        focus_mins: {},
      });
      sanitizeStore(local);

      const incoming = createSeedStore();
      incoming.tombstones = {
        '11111111-1111-4111-8111-111111111111': now - 5_000,
        '33333333-3333-4333-8333-333333333333': now - 5_000,
        'proj-obsolete': now - 5_000,
      };

      mergeStoreData(local, incoming);

      expect(local.tasks.map((t) => t.uid)).toEqual(['22222222-2222-4222-8222-222222222222']);
      expect(local.tasks[0].project_id).toBeNull();
      expect(local.habits).toHaveLength(0);
      expect(local.projects).toHaveLength(0);

      // A stale incoming tombstone (older than local.updated) must NOT prune a newer local entity
      const staleTombstoneIncoming = createSeedStore();
      staleTombstoneIncoming.tombstones = {
        '22222222-2222-4222-8222-222222222222': now - 30_000,
      };
      mergeStoreData(local, staleTombstoneIncoming);
      expect(local.tasks).toHaveLength(1);
    });
  });

  describe('Undo / Redo prefs isolation', () => {
    it('does not revert theme_mode, view, or sort_by prefs when undoing or redoing mutations', async () => {
      const { mobileEngine } = await loadFreshEngine();

      mobileEngine.createTask({ title: '测试撤销不影响偏好' });
      expect(mobileEngine.getState().data.tasks).toHaveLength(1);

      mobileEngine.updatePrefs({
        theme_mode: 'light',
        view: 'board',
        sort_by: 'priority',
      });

      const afterUndo = mobileEngine.undo();
      expect(afterUndo.state.data.tasks).toHaveLength(0);
      expect(afterUndo.state.data.prefs.theme_mode).toBe('light');
      expect(afterUndo.state.data.prefs.view).toBe('board');
      expect(afterUndo.state.data.prefs.sort_by).toBe('priority');

      mobileEngine.updatePrefs({
        theme_mode: 'dark',
        view: 'calendar',
        sort_by: 'due',
      });

      const afterRedo = mobileEngine.redo();
      expect(afterRedo.state.data.tasks).toHaveLength(1);
      expect(afterRedo.state.data.prefs.theme_mode).toBe('dark');
      expect(afterRedo.state.data.prefs.view).toBe('calendar');
      expect(afterRedo.state.data.prefs.sort_by).toBe('due');
    });
  });

  describe('Task reorder rebalance', () => {
    it('rebalances orders to clean sequential integers when adjacent orders are closer than 1e-6', async () => {
      const { mobileEngine } = await loadFreshEngine();
      mobileEngine.createTask({ title: '任务 A' });
      mobileEngine.createTask({ title: '任务 B' });
      mobileEngine.createTask({ title: '任务 C' });

      const [tA, tB, tC] = mobileEngine.getState().data.tasks;
      expect([tA.order, tB.order, tC.order]).toEqual([1, 2, 3]);

      // Normal fractional reorder (> 1e-6 apart) keeps fractional value
      const midRes = mobileEngine.reorderTask(tC.id, 1.5);
      expect(midRes.state.data.tasks.find((t) => t.id === tC.id)?.order).toBe(1.5);

      // Tight reorder (< 1e-6 from tA.order === 1) triggers rebalance to 1, 2, 3
      const tightRes = mobileEngine.reorderTask(tC.id, 1 + 5e-7);
      const sorted = [...tightRes.state.data.tasks].sort((a, b) => a.order - b.order);
      expect(sorted.map((t) => t.title)).toEqual(['任务 A', '任务 C', '任务 B']);
      expect(sorted.map((t) => t.order)).toEqual([1, 2, 3]);
    });
  });

  describe('CSV & Markdown export format parity', () => {
    it('renders CSV with UTF-8 BOM and exact 12 columns including 子任务', async () => {
      const { renderTasksCsv, sanitizeStore } = await loadFreshEngine();
      const data = structuredClone(goldenStoreRaw) as unknown as StoreData;
      sanitizeStore(data);

      const csv = renderTasksCsv(data);
      expect(csv.startsWith('\uFEFF')).toBe(true);

      const lines = csv.slice(1).trim().split('\n');
      const headers = parseCsvLine(lines[0]);
      expect(headers).toHaveLength(12);
      expect(headers).toEqual([
        'ID',
        '标题',
        '状态',
        '清单',
        '开始日期',
        '截止日期',
        '时间',
        '优先级',
        '标签',
        '子任务',
        '专注分钟',
        '备注',
      ]);

      // Every task row must have exact 12 columns
      for (const rowLine of lines.slice(1)) {
        expect(parseCsvLine(rowLine)).toHaveLength(12);
      }

      // Verify Task 3 (subtasks 2/3, due_time 18:30, tags, focus_mins 75)
      const task3Cols = parseCsvLine(lines[3]);
      expect(task3Cols[0]).toBe('3');
      expect(task3Cols[1]).toBe('发布 v2.1.0 桌面与安卓双端构建');
      expect(task3Cols[3]).toBe('工程与研发');
      expect(task3Cols[6]).toBe('18:30');
      expect(task3Cols[7]).toBe('高');
      expect(task3Cols[8]).toBe('发布;CI;跨端');
      expect(task3Cols[9]).toBe('2/3');
      expect(task3Cols[10]).toBe('75');

      // Escapes commas and quotes cleanly while preserving exact 12 columns
      data.tasks[0].title = '含逗号,与"引号"的任务';
      const escapedLines = renderTasksCsv(data).slice(1).trim().split('\n');
      const escapedCols = parseCsvLine(escapedLines[1]);
      expect(escapedCols).toHaveLength(12);
      expect(escapedCols[1]).toBe('含逗号,与"引号"的任务');
    });

    it('renders Markdown report with 专注分钟 column and adds archived_focus_mins to total focus', async () => {
      const { renderMarkdownReport, sanitizeStore } = await loadFreshEngine();
      const data = structuredClone(goldenStoreRaw) as unknown as StoreData;
      data.archived_focus_mins = 120;
      sanitizeStore(data);

      const weeklyMd = renderMarkdownReport(data, 7);
      expect(weeklyMd).toContain('# The Other 周期报告');
      expect(weeklyMd).toContain('| 习惯 | 区间打卡 | 当前连续 | 历史最长 | 专注分钟 | 状态 |');
      // 3 golden sessions (25 + 50 + 5 = 80 mins) + archived_focus_mins (120 mins) = 200 mins
      expect(weeklyMd).toContain('累计专注记录：3 次，共 200 分钟');

      const dailyMd = renderMarkdownReport(data, 1);
      expect(dailyMd).toContain('# The Other 日报');
      expect(dailyMd).toContain('专注分钟');
    });
  });

  describe('Input validation', () => {
    it('rejects empty or whitespace-only task, habit, and project names on create and update', async () => {
      const { mobileEngine } = await loadFreshEngine();

      expect(() => mobileEngine.createTask({ title: '' })).toThrow('任务标题不能为空');
      expect(() => mobileEngine.createTask({ title: '   \t\n  ' })).toThrow('任务标题不能为空');

      const taskId = mobileEngine.createTask({ title: '合法任务' }).state.data.tasks[0].id;
      expect(() => mobileEngine.updateTask(taskId, { title: '   ' })).toThrow('任务标题不能为空');

      expect(() => mobileEngine.createHabit({ name: '' })).toThrow('习惯名称不能为空');
      expect(() => mobileEngine.createHabit({ name: '   ' })).toThrow('习惯名称不能为空');

      const habitId = mobileEngine.createHabit({ name: '合法习惯' }).state.data.habits[0].id;
      expect(() => mobileEngine.updateHabit(habitId, { name: '' })).toThrow('习惯名称不能为空');

      expect(() => mobileEngine.createProject('', '#7C6FF7')).toThrow('清单名称不能为空');
      expect(() => mobileEngine.createProject('  ', '#7C6FF7')).toThrow('清单名称不能为空');

      const projId = mobileEngine.createProject('合法清单', '#7C6FF7').state.data.projects[0].id;
      expect(() => mobileEngine.updateProject(projId, '   ', '#7C6FF7')).toThrow(
        '清单名称不能为空'
      );
    });
  });
});
