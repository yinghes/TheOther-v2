<script lang="ts">
  import { ChevronLeft, ChevronRight, Clock, X } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import {
    WEEKDAY_CN,
    addDays,
    isoWeekday,
    parseDateStr,
    toDateStr,
  } from '../lib/date';

  interface Props {
    start: string | null;
    due: string | null;
    dueTime?: string | null;
    allowRange?: boolean;
    allowTime?: boolean;
    onChange: (val: { start: string | null; due: string | null; dueTime: string | null }) => void;
    onClose: () => void;
  }

  let {
    start,
    due,
    dueTime = null,
    allowRange = true,
    allowTime = true,
    onChange,
    onClose,
  }: Props = $props();

  let draftStart = $state<string | null>(null);
  let draftDue = $state<string | null>(null);
  let draftTime = $state<string>('');
  let rangeMode = $state(false);
  let rangeStage = $state<'start' | 'end'>('start');

  let viewYear = $state(app.todayDate.getFullYear());
  let viewMonth = $state(app.todayDate.getMonth());

  $effect(() => {
    draftStart = start;
    draftDue = due;
    draftTime = dueTime ?? '';
    rangeMode = Boolean(start && due && start !== due);
    const anchor = parseDateStr(due ?? start) ?? app.todayDate;
    viewYear = anchor.getFullYear();
    viewMonth = anchor.getMonth();
  });

  const today = $derived(app.todayDate);
  const todayKey = $derived(app.todayKey);

  let calendarCells = $derived.by(() => {
    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    const lead = isoWeekday(firstOfMonth) - 1;
    const gridStart = addDays(firstOfMonth, -lead);
    return Array.from({ length: 42 }, (_, i) => {
      const d = addDays(gridStart, i);
      return {
        date: d,
        key: toDateStr(d),
        day: d.getDate(),
        inMonth: d.getMonth() === viewMonth,
        isToday: toDateStr(d) === todayKey,
      };
    });
  });

  function shiftMonth(delta: number) {
    const d = new Date(viewYear, viewMonth + delta, 1);
    viewYear = d.getFullYear();
    viewMonth = d.getMonth();
  }

  function pickDay(key: string) {
    if (!allowRange || !rangeMode) {
      draftStart = null;
      draftDue = key;
      emit();
      return;
    }
    if (rangeStage === 'start') {
      draftStart = key;
      draftDue = key;
      rangeStage = 'end';
    } else {
      const s = draftStart ?? key;
      if (key < s) {
        draftStart = key;
        draftDue = s;
      } else {
        draftStart = s;
        draftDue = key;
      }
      rangeStage = 'start';
      emit();
    }
  }

  function applyPreset(daysFromToday: number) {
    const key = toDateStr(addDays(today, daysFromToday));
    if (rangeMode && rangeStage === 'end' && draftStart) {
      pickDay(key);
    } else if (rangeMode) {
      draftStart = key;
      draftDue = key;
      rangeStage = 'end';
    } else {
      draftStart = null;
      draftDue = key;
      emit();
    }
  }

  function nextWeekday(targetIso: number) {
    const cur = isoWeekday(today);
    let delta = targetIso - cur;
    if (delta <= 0) delta += 7;
    applyPreset(delta);
  }

  function emit() {
    const cleanTime = /^\d{2}:\d{2}$/.test(draftTime.trim()) ? draftTime.trim() : null;
    if (draftStart && draftDue && draftStart !== draftDue) {
      onChange({ start: draftStart, due: draftDue, dueTime: cleanTime });
    } else {
      onChange({ start: null, due: draftDue ?? draftStart, dueTime: cleanTime });
    }
  }

  function clearAll() {
    draftStart = null;
    draftDue = null;
    draftTime = '';
    onChange({ start: null, due: null, dueTime: null });
    onClose();
  }

  function inRange(key: string): boolean {
    if (!draftStart || !draftDue) return false;
    return key >= draftStart && key <= draftDue;
  }

  function isEdge(key: string): boolean {
    return key === draftStart || key === draftDue;
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="surface-popover w-[292px] p-3 space-y-3 anim-pop" onclick={(e) => e.stopPropagation()}>
  <!-- Quick Presets -->
  <div class="flex flex-wrap gap-1.5">
    <button type="button" class="btn-outline text-[11.5px] px-2 py-1 cursor-pointer" onclick={() => applyPreset(0)}>今天</button>
    <button type="button" class="btn-outline text-[11.5px] px-2 py-1 cursor-pointer" onclick={() => applyPreset(1)}>明天</button>
    <button type="button" class="btn-outline text-[11.5px] px-2 py-1 cursor-pointer" onclick={() => nextWeekday(7)}>本周日</button>
    <button type="button" class="btn-outline text-[11.5px] px-2 py-1 cursor-pointer" onclick={() => nextWeekday(1)}>下周一</button>
    {#if allowRange}
      <button
        type="button"
        class="text-[11.5px] px-2 py-1 rounded-md cursor-pointer transition-colors"
        style="
          background: {rangeMode ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
          color: {rangeMode ? 'var(--accent)' : 'var(--text-secondary)'};
          border: 1px solid {rangeMode ? 'var(--accent-ring)' : 'var(--border-subtle)'};
        "
        onclick={() => {
          rangeMode = !rangeMode;
          rangeStage = 'start';
        }}
      >
        跨天区间
      </button>
    {/if}
  </div>

  {#if rangeMode}
    <div class="flex items-center justify-between text-[11.5px] px-2 py-1 rounded-md" style="background: var(--bg-subtle); color: var(--text-secondary);">
      <span>{draftStart ?? '选择开始'} → {draftDue ?? '选择结束'}</span>
      <span style="color: var(--accent);">{rangeStage === 'start' ? '点选起点' : '点选终点'}</span>
    </div>
  {/if}

  <!-- Month Header -->
  <div class="flex items-center justify-between">
    <button type="button" class="btn-ghost w-7 h-7 flex items-center justify-center cursor-pointer" onclick={() => shiftMonth(-1)}>
      <ChevronLeft class="w-4 h-4" />
    </button>
    <span class="text-[13px] font-semibold tabular-nums">{viewYear} 年 {viewMonth + 1} 月</span>
    <button type="button" class="btn-ghost w-7 h-7 flex items-center justify-center cursor-pointer" onclick={() => shiftMonth(1)}>
      <ChevronRight class="w-4 h-4" />
    </button>
  </div>

  <!-- Weekday Labels (Mon-Sun!) -->
  <div class="grid grid-cols-7 text-center text-[11px] font-medium" style="color: var(--text-muted);">
    {#each WEEKDAY_CN as wd, i}
      <div class="py-0.5" style={i >= 5 ? 'color: var(--accent); opacity: 0.8;' : ''}>{wd}</div>
    {/each}
  </div>

  <!-- Days Grid -->
  <div class="grid grid-cols-7 gap-y-0.5 text-center">
    {#each calendarCells as cell (cell.key)}
      {const edge = $derived(isEdge(cell.key))}
      {const mid = $derived(inRange(cell.key) && !edge)}
      <button
        type="button"
        class="h-8 text-[12.5px] font-mono-num rounded-md transition-colors cursor-pointer relative flex items-center justify-center"
        style="
          background: {edge ? 'var(--accent)' : mid ? 'var(--accent-soft)' : 'transparent'};
          color: {edge ? 'var(--on-accent)' : !cell.inMonth ? 'var(--text-muted)' : 'var(--text-primary)'};
          opacity: {!cell.inMonth && !edge ? 0.45 : 1};
          outline: {cell.isToday && !edge ? '1px solid var(--accent)' : 'none'};
          outline-offset: -1px;
        "
        onclick={() => pickDay(cell.key)}
      >
        {cell.day}
      </button>
    {/each}
  </div>

  <!-- Optional Due Time -->
  {#if allowTime}
    <div class="pt-2 border-t space-y-1.5" style="border-color: var(--border-subtle);">
      <div class="flex items-center justify-between gap-2">
        <span class="flex items-center gap-1.5 text-[12px]" style="color: var(--text-secondary);">
          <Clock class="w-3.5 h-3.5" /> 提醒时间
        </span>
        <div class="flex items-center gap-1">
          <input
            type="time"
            bind:value={draftTime}
            onchange={emit}
            class="input-base h-7 px-2 text-[12px] font-mono-num"
          />
          {#if draftTime}
            <button
              type="button"
              class="btn-ghost w-6 h-6 flex items-center justify-center cursor-pointer"
              onclick={() => {
                draftTime = '';
                emit();
              }}
            >
              <X class="w-3 h-3" />
            </button>
          {/if}
        </div>
      </div>
      <div class="flex gap-1">
        {#each ['09:00', '14:00', '18:00', '21:00'] as preset}
          <button
            type="button"
            class="flex-1 text-[11px] font-mono-num py-0.5 rounded cursor-pointer"
            style="background: var(--bg-subtle); color: var(--text-secondary);"
            onclick={() => {
              draftTime = preset;
              if (!draftDue) draftDue = todayKey;
              emit();
            }}
          >
            {preset}
          </button>
        {/each}
      </div>
    </div>
  {/if}

  <!-- Footer -->
  <div class="flex items-center justify-between pt-2 border-t" style="border-color: var(--border-subtle);">
    <button type="button" class="btn-ghost text-[12px] px-2 py-1 cursor-pointer" style="color: var(--danger);" onclick={clearAll}>
      清除日期
    </button>
    <button type="button" class="btn-primary text-[12px] px-3 py-1 cursor-pointer" onclick={() => { emit(); onClose(); }}>
      完成
    </button>
  </div>
</div>
