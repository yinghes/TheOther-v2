<script lang="ts">
  import {
    Check,
    ChevronLeft,
    ChevronRight,
    PanelRightClose,
    PanelRightOpen,
    Plus,
    Search,
    X,
  } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import {
    WEEKDAY_CN,
    WEEKDAY_FULL,
    addDays,
    diffDays,
    habitHit,
    isoWeekday,
    parseDateStr,
    taskPriority,
    taskSpan,
    taskTags,
    todayDate,
    toDateStr,
    weekOf,
  } from '../lib/date';
  import { matchQuery } from '../lib/search';
  import type { Task } from '../lib/types';

  const today = $derived(app.todayDate);
  const todayKey = $derived(app.todayKey);

  let weekView = $derived(app.prefs?.cal_week_view ?? false);
  let showHabits = $derived(app.prefs?.cal_show_habits ?? true);
  let showUnscheduled = $state(true);

  let viewYear = $state(todayDate().getFullYear());
  let viewMonth = $state(todayDate().getMonth());
  let weekAnchor = $state<Date>(todayDate());

  let dragTaskId = $state<number | null>(null);
  let dropDateKey = $state<string | null>(null);
  let dayDetailKey = $state<string | null>(null);
  let quickDayKey = $state<string | null>(null);
  let quickDayTitle = $state('');
  let mobileSelectedDay = $state<string>(todayDate() ? toDateStr(todayDate()) : '');
  let mobileUnscheduledOpen = $state(false);

  // Restore saved month once on mount if present
  $effect(() => {
    const saved = app.prefs?.calendar_month;
    if (saved && /^\d{4}-\d{2}$/.test(saved)) {
      const [y, m] = saved.split('-').map(Number);
      if (y >= 2000 && m >= 1 && m <= 12) {
        viewYear = y;
        viewMonth = m - 1;
      }
    }
  });

  // Expose keyboard navigation (Left/Right/T) cleanly for BOTH Month and Week views!
  export function shiftPeriod(delta: number) {
    if (weekView) {
      weekAnchor = addDays(weekAnchor, delta * 7);
    } else {
      const d = new Date(viewYear, viewMonth + delta, 1);
      viewYear = d.getFullYear();
      viewMonth = d.getMonth();
      app.updatePrefs({
        calendar_month: `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}`,
      });
    }
  }

  export function jumpToday() {
    const t = todayDate();
    viewYear = t.getFullYear();
    viewMonth = t.getMonth();
    weekAnchor = t;
    mobileSelectedDay = toDateStr(t);
    app.updatePrefs({ calendar_month: '' });
  }

  let visibleTasks = $derived.by(() => {
    const q = app.searchQuery.trim();
    return app.tasks.filter((t) => {
      if (q && matchQuery(q, t.title, t.notes, taskTags(t).join(' ')) <= 0) return false;
      return true;
    });
  });

  let scheduledTasks = $derived(visibleTasks.filter((t) => taskSpan(t) !== null));
  let unscheduledTasks = $derived(
    visibleTasks.filter((t) => !t.done && taskSpan(t) === null).sort((a, b) => a.order - b.order)
  );
  let activeHabits = $derived(app.habits.filter((h) => !h.archived).sort((a, b) => a.order - b.order));

  // Build 6-week Month grid grouped by week rows for clean multi-day spanning!
  let monthWeeks = $derived.by(() => {
    const first = new Date(viewYear, viewMonth, 1);
    const lead = isoWeekday(first) - 1;
    const gridStart = addDays(first, -lead);
    const weeks: Array<{
      days: Array<{ date: Date; key: string; day: number; inMonth: boolean; isToday: boolean }>;
      spans: Array<{ task: Task; startCol: number; spanCols: number; lane: number; contLeft: boolean; contRight: boolean }>;
      overflowByCol: number[];
    }> = [];

    for (let w = 0; w < 6; w++) {
      const wStart = addDays(gridStart, w * 7);
      const wEnd = addDays(wStart, 6);
      const days = Array.from({ length: 7 }, (_, c) => {
        const d = addDays(wStart, c);
        return {
          date: d,
          key: toDateStr(d),
          day: d.getDate(),
          inMonth: d.getMonth() === viewMonth,
          isToday: toDateStr(d) === todayKey,
        };
      });

      // Find tasks overlapping this week
      const intersecting = scheduledTasks
        .map((task) => {
          const sp = taskSpan(task)!;
          if (sp[1] < wStart || sp[0] > wEnd) return null;
          const clampedStart = sp[0] < wStart ? wStart : sp[0];
          const clampedEnd = sp[1] > wEnd ? wEnd : sp[1];
          const startCol = diffDays(clampedStart, wStart);
          const spanCols = diffDays(clampedEnd, clampedStart) + 1;
          return {
            task,
            startCol,
            spanCols,
            contLeft: sp[0] < wStart,
            contRight: sp[1] > wEnd,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => b.spanCols - a.spanCols || a.startCol - b.startCol || a.task.order - b.task.order);

      // Lane packing (max 3 visible lanes per week row, rest counted in overflowByCol)
      const MAX_LANES = 3;
      const laneBusy: boolean[][] = Array.from({ length: MAX_LANES }, () => Array(7).fill(false));
      const spans: Array<{ task: Task; startCol: number; spanCols: number; lane: number; contLeft: boolean; contRight: boolean }> = [];
      const overflowByCol = Array(7).fill(0);

      for (const item of intersecting) {
        let placed = -1;
        for (let l = 0; l < MAX_LANES; l++) {
          let free = true;
          for (let c = item.startCol; c < item.startCol + item.spanCols; c++) {
            if (laneBusy[l][c]) {
              free = false;
              break;
            }
          }
          if (free) {
            placed = l;
            for (let c = item.startCol; c < item.startCol + item.spanCols; c++) {
              laneBusy[l][c] = true;
            }
            break;
          }
        }
        if (placed >= 0) {
          spans.push({ ...item, lane: placed });
        } else {
          for (let c = item.startCol; c < item.startCol + item.spanCols; c++) {
            overflowByCol[c]++;
          }
        }
      }

      weeks.push({ days, spans, overflowByCol });
    }
    return weeks;
  });

  // Week view days
  let weekDays = $derived(
    weekOf(weekAnchor).map((d) => ({
      date: d,
      key: toDateStr(d),
      day: d.getDate(),
      month: d.getMonth() + 1,
      wd: WEEKDAY_FULL[isoWeekday(d) - 1],
      isToday: toDateStr(d) === todayKey,
    }))
  );

  function tasksOnDay(dateKey: string): Task[] {
    const d = parseDateStr(dateKey);
    if (!d) return [];
    return scheduledTasks
      .filter((t) => {
        const sp = taskSpan(t);
        return sp ? d >= sp[0] && d <= sp[1] : false;
      })
      .sort((a, b) => Number(a.done) - Number(b.done) || a.order - b.order);
  }

  function habitHitCountOn(dateKey: string): number {
    return activeHabits.filter((h) => habitHit(h, dateKey)).length;
  }

  async function onDropOnDay(dateKey: string) {
    const tid = dragTaskId;
    dragTaskId = null;
    dropDateKey = null;
    if (tid == null) return;
    await app.rescheduleTask(tid, dateKey);
    app.showToast(`已调整任务日期至 ${dateKey}`, true);
  }

  async function submitQuickDayTask() {
    if (!quickDayKey || !quickDayTitle.trim()) {
      quickDayKey = null;
      return;
    }
    await app.createTask({ title: quickDayTitle.trim(), due: quickDayKey });
    quickDayTitle = '';
    quickDayKey = null;
  }

  let periodTitle = $derived.by(() => {
    if (!weekView) return `${viewYear} 年 ${viewMonth + 1} 月`;
    const a = weekDays[0];
    const b = weekDays[6];
    return `${a.month}/${a.day} – ${b.month}/${b.day}`;
  });
</script>

<div class="h-full flex flex-col overflow-hidden">
  <!-- Single Clean Header -->
  <header class="px-4 md:px-6 pt-4 md:pt-5 pb-3 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
    <div class="flex items-center gap-2 md:gap-3">
      <h1 class="text-[20px] md:text-[22px] font-semibold tracking-tight">日历</h1>

      <div class="flex items-center gap-1 ml-0.5">
        <button type="button" class="btn-outline w-7.5 h-7.5 flex items-center justify-center cursor-pointer" title="上一周期 (←)" onclick={() => shiftPeriod(-1)}>
          <ChevronLeft class="w-4 h-4" />
        </button>
        <button type="button" class="btn-outline h-7.5 px-2.5 text-[12px] md:text-[12.5px] cursor-pointer" title="回到今天 (T)" onclick={jumpToday}>
          今天
        </button>
        <button type="button" class="btn-outline w-7.5 h-7.5 flex items-center justify-center cursor-pointer" title="下一周期 (→)" onclick={() => shiftPeriod(1)}>
          <ChevronRight class="w-4 h-4" />
        </button>
      </div>

      <span class="text-[14px] md:text-[15px] font-semibold font-mono-num">{periodTitle}</span>
    </div>

    <div class="flex items-center gap-1.5 md:gap-2">
      <!-- Desktop Search -->
      <div class="hidden md:block relative w-44">
        <Search class="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style="color: var(--text-muted);" />
        <input
          type="text"
          bind:value={app.searchQuery}
          placeholder="筛选日历..."
          class="input-base w-full h-8 pl-8 pr-6 text-[12.5px]"
        />
        {#if app.searchQuery}
          <button type="button" class="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer" style="color: var(--text-muted);" onclick={() => (app.searchQuery = '')}>
            <X class="w-3 h-3" />
          </button>
        {/if}
      </div>

      <!-- Month / Week Segmented Switch (Desktop) -->
      <div class="hidden md:flex p-0.5 rounded-lg" style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);">
        <button
          type="button"
          class="h-7 px-2.5 rounded-md text-[12px] font-medium cursor-pointer"
          style="background: {!weekView ? 'var(--bg-card)' : 'transparent'}; color: {!weekView ? 'var(--text-primary)' : 'var(--text-muted)'};"
          onclick={() => app.updatePrefs({ cal_week_view: false })}
        >
          月
        </button>
        <button
          type="button"
          class="h-7 px-2.5 rounded-md text-[12px] font-medium cursor-pointer"
          style="background: {weekView ? 'var(--bg-card)' : 'transparent'}; color: {weekView ? 'var(--text-primary)' : 'var(--text-muted)'};"
          onclick={() => app.updatePrefs({ cal_week_view: true })}
        >
          周
        </button>
      </div>

      <!-- Habit Overlay Toggle -->
      <button
        type="button"
        class="inline-flex items-center h-8 px-2.5 rounded-lg text-[12px] cursor-pointer transition-colors shrink-0 whitespace-nowrap"
        style="
          background: {showHabits ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
          color: {showHabits ? 'var(--accent)' : 'var(--text-secondary)'};
          border: 1px solid {showHabits ? 'var(--accent-ring)' : 'var(--border-subtle)'};
        "
        onclick={() => app.updatePrefs({ cal_show_habits: !showHabits })}
      >
        习惯标记
      </button>

      <!-- Desktop Unscheduled Toggle -->
      <button
        type="button"
        class="hidden md:flex btn-outline h-8 px-2.5 text-[12px] items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
        title="展开/收起待安排侧栏"
        onclick={() => (showUnscheduled = !showUnscheduled)}
      >
        {#if showUnscheduled}<PanelRightClose class="w-3.5 h-3.5" />{:else}<PanelRightOpen class="w-3.5 h-3.5" />{/if}
        <span>待安排 ({unscheduledTasks.length})</span>
      </button>

      <!-- Mobile Unscheduled Sheet Button -->
      <button
        type="button"
        class="md:hidden btn-outline h-8 px-2.5 text-[12px] flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap"
        onclick={() => (mobileUnscheduledOpen = true)}
      >
        <span>待安排 ({unscheduledTasks.length})</span>
      </button>

      <button
        type="button"
        class="btn-primary h-8 px-3 text-[12.5px] flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap"
        onclick={() => (app.taskDrawer = { mode: 'new', presetDate: mobileSelectedDay || todayKey })}
      >
        <Plus class="w-3.5 h-3.5 shrink-0" /> 新建
      </button>
    </div>
  </header>

  <!-- Mobile Compact Month Grid + Selected Day Agenda (< 768px) -->
  <div class="md:hidden flex-1 overflow-y-auto px-4 pb-5 space-y-3.5">
    <div class="surface-card p-3 space-y-2">
      <div class="grid grid-cols-7 text-center text-[11px] font-medium" style="color: var(--text-muted);">
        {#each WEEKDAY_CN as wd, i}
          <div style={i >= 5 ? 'color: var(--accent);' : ''}>{wd}</div>
        {/each}
      </div>
      <div class="grid grid-cols-7 gap-y-1">
        {#each monthWeeks as week}
          {#each week.days as cell (cell.key)}
            {const selected = $derived(mobileSelectedDay === cell.key)}
            {const dayTasks = $derived(tasksOnDay(cell.key))}
            {const hHits = $derived(showHabits ? habitHitCountOn(cell.key) : 0)}
            <button
              type="button"
              class="h-11 rounded-lg flex flex-col items-center justify-center gap-1 cursor-pointer transition-colors"
              style="
                background: {selected ? 'var(--accent)' : cell.isToday ? 'var(--accent-soft)' : 'transparent'};
                color: {selected ? 'var(--on-accent)' : cell.inMonth ? 'var(--text-primary)' : 'var(--text-muted)'};
                opacity: {!cell.inMonth && !selected ? 0.38 : 1};
              "
              onclick={() => (mobileSelectedDay = cell.key)}
            >
              <span class="text-[13px] font-mono-num font-medium leading-none">{cell.day}</span>
              <div class="flex items-center gap-0.5 h-1.5">
                {#if dayTasks.length > 0}
                  <span class="w-1.5 h-1.5 rounded-full" style="background: {selected ? '#fff' : 'var(--accent)'};"></span>
                {/if}
                {#if hHits > 0}
                  <span class="w-1.5 h-1.5 rounded-full" style="background: {selected ? 'rgba(255,255,255,0.75)' : 'var(--success)'};"></span>
                {/if}
              </div>
            </button>
          {/each}
        {/each}
      </div>
    </div>

    <!-- Selected Day Agenda -->
    <div class="surface-card p-4 space-y-3">
      <div class="flex items-center justify-between">
        <span class="text-[14px] font-semibold font-mono-num">
          {mobileSelectedDay} {mobileSelectedDay === todayKey ? '· 今天' : ''}
        </span>
        <button
          type="button"
          class="btn-outline h-7.5 px-2.5 text-[12px] flex items-center gap-1 cursor-pointer"
          onclick={() => {
            quickDayKey = mobileSelectedDay;
            quickDayTitle = '';
          }}
        >
          <Plus class="w-3.5 h-3.5" /> 在该日添加
        </button>
      </div>

      {#if tasksOnDay(mobileSelectedDay).length === 0}
        <div class="py-4 text-center text-[12.5px]" style="color: var(--text-muted);">当日暂无日程任务</div>
      {:else}
        <div class="space-y-1.5">
          {#each tasksOnDay(mobileSelectedDay) as t (t.id)}
            {const prio = $derived(taskPriority(t))}
            <div class="flex items-center gap-2.5 p-2.5 rounded-lg" style="background: var(--bg-subtle); opacity: {t.done ? 0.58 : 1};">
              <button
                type="button"
                class="w-5 h-5 rounded-[5px] flex items-center justify-center shrink-0 cursor-pointer"
                style="
                  background: {t.done ? 'var(--accent)' : 'transparent'};
                  border: 1.5px solid {t.done ? 'var(--accent)' : prio === '高' ? 'var(--danger)' : 'var(--border-strong)'};
                  color: var(--on-accent);
                "
                onclick={() => app.toggleTask(t.id)}
              >
                {#if t.done}<Check class="w-3 h-3" strokeWidth={2.8} />{/if}
              </button>
              <button
                type="button"
                class="flex-1 min-w-0 text-left text-[13.5px] cursor-pointer"
                style="text-decoration: {t.done ? 'line-through' : 'none'};"
                onclick={() => (app.taskDrawer = { mode: 'edit', id: t.id })}
              >
                <div class="truncate font-medium">{t.title}</div>
                {#if t.due_time}
                  <div class="text-[11px] font-mono-num" style="color: var(--accent);">{t.due_time}</div>
                {/if}
              </button>
            </div>
          {/each}
        </div>
      {/if}

      {#if showHabits && activeHabits.length > 0 && mobileSelectedDay <= todayKey}
        <div class="pt-3 border-t space-y-2" style="border-color: var(--border-subtle);">
          <div class="text-[11.5px] font-medium" style="color: var(--text-muted);">当日习惯打卡</div>
          <div class="flex flex-wrap gap-1.5">
            {#each activeHabits as h (h.id)}
              {const hit = $derived(habitHit(h, mobileSelectedDay))}
              <button
                type="button"
                class="h-8 px-2.5 rounded-lg text-[12px] flex items-center gap-1.5 cursor-pointer"
                style="
                  background: {hit ? 'var(--success-soft)' : 'var(--bg-subtle)'};
                  color: {hit ? 'var(--success)' : 'var(--text-secondary)'};
                  border: 1px solid {hit ? 'rgba(52,211,153,0.3)' : 'var(--border-subtle)'};
                "
                onclick={() => app.toggleHabitDay(h.id, mobileSelectedDay)}
              >
                {#if hit}<Check class="w-3.5 h-3.5" />{/if}
                <span>{h.name}</span>
              </button>
            {/each}
          </div>
        </div>
      {/if}
    </div>
  </div>

  <!-- Desktop Main Calendar + Scrollable Unscheduled Sidebar -->
  <div class="hidden md:flex flex-1 overflow-hidden px-6 pb-5 gap-4">
    <!-- Calendar Canvas -->
    <div class="flex-1 flex flex-col min-w-0 surface-card overflow-hidden">
      {#if !weekView}
        <!-- Month View Weekday Header -->
        <div class="grid grid-cols-7 border-b shrink-0 text-[12px] font-medium" style="border-color: var(--border-subtle); background: var(--bg-subtle);">
          {#each WEEKDAY_CN as wd, i}
            <div class="py-2 text-center" style="color: {i >= 5 ? 'var(--accent)' : 'var(--text-muted)'};">
              周{wd}
            </div>
          {/each}
        </div>

        <!-- 6 Week Rows with Continuous Spanning Task Bars & Full Drag Support -->
        <div class="flex-1 grid grid-rows-6 min-h-0">
          {#each monthWeeks as week, wIdx}
            <div class="relative grid grid-cols-7 border-b last:border-b-0 min-h-0" style="border-color: var(--border-subtle);">
              <!-- Background Day Cells (Drop targets + Click to quick-add) -->
              {#each week.days as cell, cIdx (cell.key)}
                {const isDrop = $derived(dropDateKey === cell.key)}
                {const hHits = $derived(showHabits ? habitHitCountOn(cell.key) : 0)}
                {const overflow = $derived(week.overflowByCol[cIdx])}
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <div
                  class="border-r last:border-r-0 p-1.5 flex flex-col justify-between transition-colors relative overflow-hidden"
                  style="
                    border-color: var(--border-subtle);
                    background: {isDrop ? 'var(--accent-soft)' : cell.isToday ? 'rgba(124, 111, 247, 0.05)' : 'transparent'};
                  "
                  ondragover={(e) => {
                    e.preventDefault();
                    dropDateKey = cell.key;
                  }}
                  ondragleave={() => {
                    if (dropDateKey === cell.key) dropDateKey = null;
                  }}
                  ondrop={() => onDropOnDay(cell.key)}
                  onclick={() => {
                    quickDayKey = cell.key;
                    quickDayTitle = '';
                  }}
                >
                  <div class="flex items-center justify-between">
                    <span
                      class="w-6 h-6 rounded-md flex items-center justify-center text-[12px] font-mono-num font-medium"
                      style="
                        background: {cell.isToday ? 'var(--accent)' : 'transparent'};
                        color: {cell.isToday ? 'var(--on-accent)' : cell.inMonth ? 'var(--text-primary)' : 'var(--text-muted)'};
                        opacity: {!cell.inMonth && !cell.isToday ? 0.4 : 1};
                      "
                    >
                      {cell.day}
                    </span>

                    {#if showHabits && hHits > 0}
                      <span
                        class="text-[10px] font-mono-num px-1 rounded"
                        style="background: var(--success-soft); color: var(--success);"
                        title="当日完成 {hHits} 项习惯"
                      >
                        ✓{hHits}
                      </span>
                    {/if}
                  </div>

                  {#if overflow > 0}
                    <button
                      type="button"
                      class="text-[10.5px] font-mono-num text-left px-1 rounded hover:bg-white/10 cursor-pointer relative z-20 self-start"
                      style="color: var(--accent);"
                      onclick={(e) => {
                        e.stopPropagation();
                        dayDetailKey = cell.key;
                      }}
                    >
                      +{overflow} 更多
                    </button>
                  {/if}
                </div>
              {/each}

              <!-- Continuous Multi-Day Task Bars Overlay -->
              <div class="pointer-events-none absolute inset-x-0 top-[30px] bottom-[18px] px-0.5">
                {#each week.spans as sp (`${wIdx}-${sp.task.id}`)}
                  {const prio = $derived(taskPriority(sp.task))}
                  {const leftPct = $derived((sp.startCol / 7) * 100)}
                  {const widthPct = $derived((sp.spanCols / 7) * 100)}
                  <button
                    type="button"
                    draggable="true"
                    class="pointer-events-auto absolute h-[20px] px-1.5 text-[11.5px] flex items-center gap-1 truncate cursor-grab active:cursor-grabbing transition-opacity hover:brightness-110"
                    style="
                      left: calc({leftPct}% + 2px);
                      width: calc({widthPct}% - 4px);
                      top: {sp.lane * 22}px;
                      border-radius: {sp.contLeft ? '0' : '4px'} {sp.contRight ? '0' : '4px'} {sp.contRight ? '0' : '4px'} {sp.contLeft ? '0' : '4px'};
                      background: {sp.task.done ? 'var(--bg-subtle)' : prio === '高' ? 'var(--danger-soft)' : 'var(--accent-soft)'};
                      color: {sp.task.done ? 'var(--text-muted)' : prio === '高' ? 'var(--danger)' : 'var(--text-primary)'};
                      border-left: {sp.contLeft ? 'none' : `2px solid ${sp.task.done ? 'var(--text-muted)' : prio === '高' ? 'var(--danger)' : 'var(--accent)'}`};
                      text-decoration: {sp.task.done ? 'line-through' : 'none'};
                    "
                    title="{sp.task.title}{sp.task.due_time ? ` (${sp.task.due_time})` : ''}"
                    ondragstart={(e) => {
                      e.stopPropagation();
                      dragTaskId = sp.task.id;
                    }}
                    ondragend={() => {
                      dragTaskId = null;
                      dropDateKey = null;
                    }}
                    onclick={(e) => {
                      e.stopPropagation();
                      app.taskDrawer = { mode: 'edit', id: sp.task.id };
                    }}
                  >
                    <span class="truncate">{sp.task.title}</span>
                  </button>
                {/each}
              </div>
            </div>
          {/each}
        </div>
      {:else}
        <!-- Week View: 7 Full-Height Scrollable Columns -->
        <div class="flex-1 grid grid-cols-7 min-h-0">
          {#each weekDays as wd (wd.key)}
            {const dayTasks = $derived(tasksOnDay(wd.key))}
            {const isDrop = $derived(dropDateKey === wd.key)}
            <div
              class="flex flex-col border-r last:border-r-0 min-h-0 transition-colors"
              style="
                border-color: var(--border-subtle);
                background: {isDrop ? 'var(--accent-soft)' : wd.isToday ? 'rgba(124, 111, 247, 0.04)' : 'transparent'};
              "
              role="region"
              aria-label={wd.key}
              ondragover={(e) => {
                e.preventDefault();
                dropDateKey = wd.key;
              }}
              ondragleave={() => {
                if (dropDateKey === wd.key) dropDateKey = null;
              }}
              ondrop={() => onDropOnDay(wd.key)}
            >
              <!-- Day Column Header -->
              <div class="p-2.5 border-b text-center shrink-0" style="border-color: var(--border-subtle); background: var(--bg-subtle);">
                <div class="text-[11px]" style="color: {wd.isToday ? 'var(--accent)' : 'var(--text-muted)'};">{wd.wd}</div>
                <div
                  class="text-[15px] font-semibold font-mono-num mt-0.5 inline-flex w-7 h-7 items-center justify-center rounded-lg"
                  style="background: {wd.isToday ? 'var(--accent)' : 'transparent'}; color: {wd.isToday ? 'var(--on-accent)' : 'var(--text-primary)'};"
                >
                  {wd.day}
                </div>
              </div>

              <!-- Scrollable Tasks + Habits (Nothing silently truncated!) -->
              <div class="flex-1 overflow-y-auto p-2 space-y-1.5">
                {#each dayTasks as t (t.id)}
                  {const prio = $derived(taskPriority(t))}
                  <div
                    role="listitem"
                    class="rounded-lg p-2 text-[12px] border flex items-start gap-1.5 cursor-grab active:cursor-grabbing transition-colors"
                    style="
                      background: var(--bg-card);
                      border-color: var(--border-subtle);
                      opacity: {t.done ? 0.55 : 1};
                    "
                    draggable="true"
                    ondragstart={() => (dragTaskId = t.id)}
                    ondragend={() => {
                      dragTaskId = null;
                      dropDateKey = null;
                    }}
                  >
                    <button
                      type="button"
                      class="w-3.5 h-3.5 mt-0.5 rounded flex items-center justify-center shrink-0 cursor-pointer"
                      style="
                        background: {t.done ? 'var(--accent)' : 'transparent'};
                        border: 1.5px solid {t.done ? 'var(--accent)' : prio === '高' ? 'var(--danger)' : 'var(--border-strong)'};
                        color: var(--on-accent);
                      "
                      onclick={() => app.toggleTask(t.id)}
                    >
                      {#if t.done}<Check class="w-2.5 h-2.5" strokeWidth={3} />{/if}
                    </button>
                    <button
                      type="button"
                      class="flex-1 min-w-0 text-left leading-snug cursor-pointer"
                      style="text-decoration: {t.done ? 'line-through' : 'none'};"
                      onclick={() => (app.taskDrawer = { mode: 'edit', id: t.id })}
                    >
                      <div class="line-clamp-2">{t.title}</div>
                      {#if t.due_time}
                        <div class="text-[10.5px] font-mono-num mt-0.5" style="color: var(--accent);">{t.due_time}</div>
                      {/if}
                    </button>
                  </div>
                {/each}

                {#if showHabits && activeHabits.length > 0 && wd.key <= todayKey}
                  <div class="pt-2 mt-2 border-t space-y-1" style="border-color: var(--border-subtle);">
                    <div class="text-[10.5px]" style="color: var(--text-muted);">习惯</div>
                    {#each activeHabits as h (h.id)}
                      {const hit = $derived(habitHit(h, wd.key))}
                      <button
                        type="button"
                        class="w-full flex items-center gap-1.5 px-1.5 py-1 rounded text-[11.5px] text-left cursor-pointer transition-colors"
                        style="
                          background: {hit ? 'var(--success-soft)' : 'var(--bg-subtle)'};
                          color: {hit ? 'var(--success)' : 'var(--text-secondary)'};
                        "
                        onclick={() => app.toggleHabitDay(h.id, wd.key)}
                      >
                        <span class="w-3 h-3 rounded-sm flex items-center justify-center shrink-0" style="border: 1px solid currentColor;">
                          {#if hit}<Check class="w-2.5 h-2.5" />{/if}
                        </span>
                        <span class="truncate">{h.name}</span>
                      </button>
                    {/each}
                  </div>
                {/if}

                <button
                  type="button"
                  class="w-full btn-ghost h-7 text-[11.5px] flex items-center justify-center gap-1 cursor-pointer"
                  onclick={() => {
                    quickDayKey = wd.key;
                    quickDayTitle = '';
                  }}
                >
                  <Plus class="w-3 h-3" /> 添加
                </button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>

    <!-- Properly Scrollable Unscheduled Sidebar -->
    {#if showUnscheduled}
      <aside class="w-[236px] shrink-0 surface-card flex flex-col overflow-hidden">
        <div class="px-3.5 h-10 border-b flex items-center justify-between shrink-0" style="border-color: var(--border-subtle); background: var(--bg-subtle);">
          <span class="text-[12.5px] font-semibold">待安排</span>
          <span class="text-[11.5px] font-mono-num" style="color: var(--text-muted);">{unscheduledTasks.length}</span>
        </div>
        <div class="px-3 py-2 text-[11px] border-b shrink-0" style="border-color: var(--border-subtle); color: var(--text-muted);">
          拖动任务到左侧任意日期即可排期
        </div>
        <div class="flex-1 overflow-y-auto p-2 space-y-1.5">
          {#if unscheduledTasks.length === 0}
            <div class="py-10 text-center text-[12px]" style="color: var(--text-muted);">暂无待安排任务</div>
          {:else}
            {#each unscheduledTasks as t (t.id)}
              <button
                type="button"
                draggable="true"
                class="w-full text-left p-2.5 rounded-lg border text-[12.5px] cursor-grab active:cursor-grabbing transition-colors hover:border-white/20"
                style="background: var(--bg-subtle); border-color: var(--border-subtle);"
                ondragstart={() => (dragTaskId = t.id)}
                ondragend={() => {
                  dragTaskId = null;
                  dropDateKey = null;
                }}
                onclick={() => (app.taskDrawer = { mode: 'edit', id: t.id })}
              >
                <div class="line-clamp-2 font-medium">{t.title}</div>
              </button>
            {/each}
          {/if}
        </div>
      </aside>
    {/if}
  </div>
</div>

<!-- Quick-Add Task for Clicked Day Modal -->
{#if quickDayKey}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50 flex items-center justify-center p-4 anim-fade"
    style="background: rgba(0, 0, 0, 0.45);"
    onclick={() => (quickDayKey = null)}
  >
    <div class="surface-modal w-full max-w-[380px] p-4 space-y-3 anim-pop" onclick={(e) => e.stopPropagation()}>
      <div class="flex items-center justify-between">
        <span class="text-[13.5px] font-semibold">在 <span class="font-mono-num" style="color: var(--accent);">{quickDayKey}</span> 新建任务</span>
        <button type="button" class="btn-ghost w-6 h-6 flex items-center justify-center cursor-pointer" onclick={() => (quickDayKey = null)}>
          <X class="w-3.5 h-3.5" />
        </button>
      </div>
      <input
        type="text"
        enterkeyhint="done"
        bind:value={quickDayTitle}
        placeholder={app.isMobile ? '输入任务标题...' : '输入任务标题，回车创建...'}
        class="input-base w-full h-9.5 px-3 text-[13.5px]"
        onkeydown={(e) => {
          if (e.key === 'Enter') submitQuickDayTask();
          if (e.key === 'Escape') quickDayKey = null;
        }}
      />
      <div class="flex items-center justify-between">
        <button
          type="button"
          class="btn-ghost text-[12px] px-2 py-1 cursor-pointer"
          onclick={() => {
            const d = quickDayKey;
            quickDayKey = null;
            app.taskDrawer = { mode: 'new', presetDate: d };
          }}
        >
          展开完整抽屉...
        </button>
        <button type="button" class="btn-primary h-8 px-3.5 text-[12.5px] cursor-pointer" disabled={!quickDayTitle.trim()} onclick={submitQuickDayTask}>
          创建
        </button>
      </div>
    </div>
  </div>
{/if}

<!-- Mobile Unscheduled Bottom Sheet -->
{#if mobileUnscheduledOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50 flex items-end md:hidden anim-fade"
    style="background: rgba(0, 0, 0, 0.5);"
    onclick={() => (mobileUnscheduledOpen = false)}
  >
    <div
      class="w-full rounded-t-2xl border-t p-4 space-y-3 max-h-[70dvh] flex flex-col safe-bottom anim-sheet"
      style="background: var(--bg-elevated); border-color: var(--border-default);"
      onclick={(e) => e.stopPropagation()}
    >
      <div class="w-10 h-1 rounded-full mx-auto shrink-0" style="background: var(--border-strong);"></div>
      <div class="flex items-center justify-between shrink-0">
        <span class="text-[14px] font-semibold">待安排任务 ({unscheduledTasks.length})</span>
        <button type="button" class="btn-ghost w-7 h-7 flex items-center justify-center cursor-pointer" onclick={() => (mobileUnscheduledOpen = false)}>
          <X class="w-4 h-4" />
        </button>
      </div>
      <div class="text-[12px] shrink-0" style="color: var(--text-muted);">
        点击「排到该日」可将任务直接安排到当前选中日期（{mobileSelectedDay}）
      </div>
      <div class="flex-1 overflow-y-auto space-y-2">
        {#if unscheduledTasks.length === 0}
          <div class="py-8 text-center text-[13px]" style="color: var(--text-muted);">暂无待安排任务</div>
        {:else}
          {#each unscheduledTasks as t (t.id)}
            <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl" style="background: var(--bg-subtle);">
              <span class="text-[13.5px] truncate flex-1">{t.title}</span>
              <button
                type="button"
                class="btn-primary h-7.5 px-2.5 text-[12px] shrink-0 cursor-pointer"
                onclick={async () => {
                  await app.rescheduleTask(t.id, mobileSelectedDay);
                  app.showToast(`已排期到 ${mobileSelectedDay}`, true);
                }}
              >
                排到该日
              </button>
            </div>
          {/each}
        {/if}
      </div>
    </div>
  </div>
{/if}

<!-- Day Overflow Detail Popover -->
{#if dayDetailKey}
  {const list = $derived(tasksOnDay(dayDetailKey))}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50 flex items-center justify-center p-4 anim-fade"
    style="background: rgba(0, 0, 0, 0.45);"
    onclick={() => (dayDetailKey = null)}
  >
    <div class="surface-modal w-full max-w-[380px] p-4 space-y-3 anim-pop" onclick={(e) => e.stopPropagation()}>
      <div class="flex items-center justify-between">
        <span class="text-[14px] font-semibold font-mono-num">{dayDetailKey}（{list.length} 项）</span>
        <button type="button" class="btn-ghost w-6 h-6 flex items-center justify-center cursor-pointer" onclick={() => (dayDetailKey = null)}>
          <X class="w-3.5 h-3.5" />
        </button>
      </div>
      <div class="max-h-72 overflow-y-auto space-y-1.5">
        {#each list as t (t.id)}
          <div class="flex items-center gap-2 p-2 rounded-lg" style="background: var(--bg-subtle);">
            <button
              type="button"
              class="w-4 h-4 rounded flex items-center justify-center shrink-0 cursor-pointer"
              style="background: {t.done ? 'var(--accent)' : 'transparent'}; border: 1.5px solid {t.done ? 'var(--accent)' : 'var(--border-strong)'}; color: #fff;"
              onclick={() => app.toggleTask(t.id)}
            >
              {#if t.done}<Check class="w-3 h-3" />{/if}
            </button>
            <button
              type="button"
              class="flex-1 text-left text-[13px] truncate cursor-pointer"
              style="text-decoration: {t.done ? 'line-through' : 'none'};"
              onclick={() => {
                dayDetailKey = null;
                app.taskDrawer = { mode: 'edit', id: t.id };
              }}
            >
              {t.title}
            </button>
          </div>
        {/each}
      </div>
    </div>
  </div>
{/if}
