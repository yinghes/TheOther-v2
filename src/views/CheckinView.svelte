<script lang="ts">
  import {
    Archive,
    ArrowDownToLine,
    Check,
    ChevronDown,
    ChevronRight,
    Coffee,
    Flame,
    GripVertical,
    MessageSquare,
    Minus,
    MoreHorizontal,
    Plus,
    RotateCcw,
    Timer,
    X,
  } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import {
    WEEKDAY_CN,
    WEEKDAY_FULL,
    formatFocusHours,
    formatMonthDayCN,
    habitCountOn,
    habitHit,
    habitIsScheduled,
    habitIsSkipped,
    habitStreak,
    habitTotalFocus,
    habitWeekHits,
    isoWeekday,
    lastNDays,
    toDateStr,
    weekOf,
  } from '../lib/date';
  import type { Habit } from '../lib/types';

  let quickName = $state('');
  let quickTarget = $state(1);
  let noteEditingId = $state<number | null>(null);
  let noteDraft = $state('');
  let showArchived = $state(false);
  let showImportPop = $state(false);
  let dragHabitId = $state<number | null>(null);
  let dragOverId = $state<number | null>(null);
  let selected30Day = $state<{
    habitId: number;
    habitName: string;
    key: string;
    hit: boolean;
    skip: boolean;
    cnt: number;
    target: number;
    note?: string;
  } | null>(null);

  const today = $derived(app.todayDate);
  const todayKey = $derived(app.todayKey);
  const weekDays = $derived(weekOf(today));
  const recent30 = $derived(lastNDays(today, 30));

  let activeHabits = $derived(
    [...app.habits.filter((h) => !h.archived)].sort((a, b) => a.order - b.order)
  );
  let archivedHabits = $derived(app.habits.filter((h) => h.archived));
  let importableTasks = $derived(app.tasks.filter((t) => !t.done));

  let scheduledToday = $derived(activeHabits.filter((h) => habitIsScheduled(h, today)));
  let doneTodayCount = $derived(scheduledToday.filter((h) => habitHit(h, todayKey)).length);
  let progressPct = $derived(
    scheduledToday.length > 0 ? Math.round((doneTodayCount / scheduledToday.length) * 100) : 0
  );
  let nextPendingId = $derived(
    scheduledToday.find((h) => !habitHit(h, todayKey) && !habitIsSkipped(h, todayKey))?.id ?? null
  );

  async function submitQuickHabit() {
    const clean = quickName.trim();
    if (!clean) return;
    await app.createHabit({ name: clean, daily_target: quickTarget });
    quickName = '';
    quickTarget = 1;
  }

  function startEditNote(h: Habit) {
    if (noteEditingId === h.id) {
      noteEditingId = null;
      return;
    }
    noteEditingId = h.id;
    noteDraft = h.notes?.[todayKey] ?? '';
  }

  async function saveNote(habitId: number) {
    await app.setHabitNote(habitId, todayKey, noteDraft);
    noteEditingId = null;
  }

  function handleHabitContextMenu(e: MouseEvent, h: Habit) {
    const skipped = habitIsSkipped(h, todayKey);
    app.openContextMenu(
      e,
      [
        {
          label: '编辑习惯设置',
          onClick: () => (app.habitDrawer = { mode: 'edit', id: h.id }),
        },
        {
          label: '开始专注计时',
          onClick: async () => {
            await app.startFocus('countdown', app.prefs?.focus_default_mins ?? 25, {
              kind: 'habit',
              id: h.id,
              title: h.name,
            });
            app.focusPopoverOpen = true;
          },
        },
        {
          label: '记录今日备注',
          onClick: () => startEditNote(h),
        },
        {
          label: skipped ? '取消今日休息日' : '标记今日休息（不断连）',
          onClick: () => app.toggleHabitSkip(h.id, todayKey),
        },
        { label: '', divider: true },
        {
          label: '结束打卡（保留历史）',
          onClick: () => app.archiveHabit(h.id),
        },
        {
          label: '删除习惯',
          danger: true,
          onClick: () => app.deleteHabit(h.id),
        },
      ],
      h.name
    );
  }

  async function onDropHabit(targetId: number) {
    if (dragHabitId == null || dragHabitId === targetId) {
      dragHabitId = null;
      dragOverId = null;
      return;
    }
    const ids = activeHabits.map((h) => h.id);
    const fromIdx = ids.indexOf(dragHabitId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx >= 0 && toIdx >= 0) {
      ids.splice(fromIdx, 1);
      ids.splice(toIdx, 0, dragHabitId);
      await app.reorderHabits(ids);
    }
    dragHabitId = null;
    dragOverId = null;
  }
</script>

<div class="h-full overflow-y-auto">
  <div class="max-w-[920px] mx-auto px-4 py-4 md:px-6 md:py-6 space-y-4 md:space-y-5">
    <!-- Unified Single-Row Header (No duplicate banners!) -->
    <header class="flex flex-wrap items-center justify-between gap-3">
      <div class="space-y-1">
        <div class="flex items-baseline gap-2.5">
          <h1 class="text-[20px] md:text-[22px] font-semibold tracking-tight">打卡</h1>
          <span class="text-[12.5px] md:text-[13px]" style="color: var(--text-secondary);">
            {formatMonthDayCN(today)} · {WEEKDAY_FULL[isoWeekday(today) - 1]}
          </span>
        </div>
        {#if scheduledToday.length > 0}
          <div class="flex items-center gap-3">
            <div class="w-32 md:w-40 h-1.5 rounded-full overflow-hidden" style="background: var(--bg-active);">
              <div
                class="h-full rounded-full transition-[width] duration-300"
                style="width: {progressPct}%; background: {doneTodayCount === scheduledToday.length ? 'var(--success)' : 'var(--accent)'};"
              ></div>
            </div>
            <span class="text-[12px] font-mono-num" style="color: {doneTodayCount === scheduledToday.length ? 'var(--success)' : 'var(--text-muted)'};">
              今日 {doneTodayCount} / {scheduledToday.length}
              {#if doneTodayCount === scheduledToday.length} · 全部达成{/if}
            </span>
          </div>
        {/if}
      </div>

      <div class="flex items-center gap-2 relative shrink-0">
        {#if importableTasks.length > 0}
          <button
            type="button"
            class="btn-outline h-8.5 px-2.5 md:px-3 text-[12px] md:text-[12.5px] flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
            onclick={() => (showImportPop = !showImportPop)}
          >
            <ArrowDownToLine class="w-3.5 h-3.5 shrink-0" />
            <span class="hidden sm:inline">从待办导入 ({importableTasks.length})</span>
            <span class="sm:hidden">导入 ({importableTasks.length})</span>
          </button>
        {/if}
        <button
          type="button"
          class="btn-primary h-8.5 px-3 md:px-3.5 text-[12.5px] md:text-[13px] flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
          onclick={() => (app.habitDrawer = { mode: 'new' })}
        >
          <Plus class="w-4 h-4 shrink-0" /> 新建习惯
        </button>

        {#if showImportPop}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="fixed inset-0 z-30" onclick={() => (showImportPop = false)}></div>
          <div class="surface-popover absolute right-0 top-10 z-40 w-[min(20rem,calc(100vw-2rem))] p-2 space-y-1 anim-pop">
            <div class="px-2 py-1 text-[11.5px]" style="color: var(--text-muted);">
              选择一条未完成待办转为习惯（从清单移出，支持撤销）
            </div>
            <div class="max-h-60 overflow-y-auto space-y-0.5">
              {#each importableTasks as t (t.id)}
                <button
                  type="button"
                  class="w-full text-left px-2.5 py-2 rounded-lg text-[13px] hover:bg-white/5 truncate cursor-pointer"
                  onclick={async () => {
                    showImportPop = false;
                    await app.importTaskToHabit(t.id);
                  }}
                >
                  {t.title}
                </button>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    </header>

    <!-- Inline Quick-Add Habit Bar (Stacks cleanly on mobile so chips never overflow!) -->
    <div
      class="surface-card flex flex-col md:flex-row md:items-center gap-2 px-3 py-2.5 md:py-0 md:h-11 transition-colors overflow-hidden"
      style="border-color: {quickName.trim() ? 'var(--accent-ring)' : 'var(--border-subtle)'};"
    >
      <div class="flex items-center gap-2 flex-1 min-w-0">
        <Plus class="w-4 h-4 shrink-0" style="color: var(--text-muted);" />
        <input
          type="text"
          enterkeyhint="done"
          bind:value={quickName}
          placeholder={app.isMobile ? '快速添加一个新习惯...' : '快速添加一个新习惯，按回车立即创建...'}
          class="flex-1 min-w-0 w-full bg-transparent border-0 outline-none text-[13.5px]"
          style="color: var(--text-primary);"
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submitQuickHabit();
            }
          }}
        />
        {#if quickName.trim()}
          <button
            type="button"
            class="md:hidden btn-primary h-7 px-3 text-[12px] shrink-0 whitespace-nowrap cursor-pointer"
            onclick={submitQuickHabit}
          >
            添加
          </button>
        {/if}
      </div>

      <div
        class="flex items-center justify-between md:justify-end gap-2 pt-2 md:pt-0 border-t md:border-t-0 shrink-0"
        style="border-color: var(--border-subtle);"
      >
        <span class="md:hidden text-[11px]" style="color: var(--text-muted);">每日目标</span>
        <div class="flex items-center gap-1 flex-wrap">
          {#each [1, 3, 8] as t}
            <button
              type="button"
              class="h-6.5 px-2.5 md:px-2 rounded-md text-[11.5px] font-mono-num whitespace-nowrap cursor-pointer transition-colors"
              style="
                background: {quickTarget === t ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
                color: {quickTarget === t ? 'var(--accent)' : 'var(--text-muted)'};
              "
              title="每日目标次数"
              onclick={() => (quickTarget = t)}
            >
              {t === 1 ? '单次' : `${t}次/日`}
            </button>
          {/each}
          {#if quickName.trim()}
            <button
              type="button"
              class="hidden md:inline-flex items-center btn-primary h-7 px-3 text-[12px] ml-1 shrink-0 whitespace-nowrap cursor-pointer"
              onclick={submitQuickHabit}
            >
              添加
            </button>
          {/if}
        </div>
      </div>
    </div>

    <!-- Active Habits List -->
    {#if activeHabits.length === 0}
      <div class="surface-card p-10 text-center space-y-3">
        <p class="text-[14px]" style="color: var(--text-secondary);">还没有进行中的习惯</p>
        <p class="text-[12.5px]" style="color: var(--text-muted);">在上方输入框直接键入习惯名，或点击按钮开始建立你的日常节律。</p>
        <button
          type="button"
          class="btn-primary h-8.5 px-4 text-[13px] cursor-pointer"
          onclick={() => (app.habitDrawer = { mode: 'new' })}
        >
          创建第一个习惯
        </button>
      </div>
    {:else}
      <!-- Aligned Weekday Header Row for 7-day Strip (Desktop only; mobile renders inline labels inside each card) -->
      <div class="space-y-2.5 md:space-y-2">
        <div class="hidden md:flex items-center justify-end pr-[135px] gap-1.5 text-[11px] font-medium" style="color: var(--text-muted);">
          {#each weekDays as wd, idx}
            {const isToday = $derived(toDateStr(wd) === todayKey)}
            <div class="w-6 text-center" style={isToday ? 'color: var(--accent); font-weight: 600;' : ''}>
              {WEEKDAY_CN[idx]}
            </div>
          {/each}
        </div>

        {#each activeHabits as h (h.id)}
          {const done = $derived(habitHit(h, todayKey))}
          {const skipped = $derived(habitIsSkipped(h, todayKey))}
          {const scheduled = $derived(habitIsScheduled(h, today))}
          {const count = $derived(habitCountOn(h, todayKey))}
          {const target = $derived(Math.max(1, h.daily_target || 1))}
          {const streak = $derived(habitStreak(h, today))}
          {const weekHits = $derived(habitWeekHits(h, today))}
          {const weekDenom = $derived(h.schedule_days?.length ? h.schedule_days.length : (h.weekly || 7))}
          {const focusMins = $derived(habitTotalFocus(h))}
          {const todayNote = $derived(h.notes?.[todayKey] ?? '')}
          {const isNext = $derived(h.id === nextPendingId)}

          <div
            role="listitem"
            class="surface-card group transition-all"
            style="
              border-color: {dragOverId === h.id ? 'var(--accent)' : done ? 'rgba(52, 211, 153, 0.22)' : 'var(--border-subtle)'};
              opacity: {!scheduled && !done ? 0.72 : 1};
            "
            draggable="true"
            ondragstart={() => (dragHabitId = h.id)}
            ondragover={(e) => {
              e.preventDefault();
              dragOverId = h.id;
            }}
            ondragleave={() => {
              if (dragOverId === h.id) dragOverId = null;
            }}
            ondrop={() => onDropHabit(h.id)}
            ondragend={() => {
              dragHabitId = null;
              dragOverId = null;
            }}
            oncontextmenu={(e) => handleHabitContextMenu(e, h)}
          >
            <div class="flex flex-col md:flex-row md:items-center gap-2.5 md:gap-3 px-3.5 py-3">
              <!-- Top row (on mobile): Drag handle + Habit Info + Mobile Check-in Button -->
              <div class="flex items-center gap-2.5 md:gap-3 flex-1 min-w-0">
                <!-- Drag handle (desktop) -->
                <div class="hidden md:block opacity-0 group-hover:opacity-60 hover:!opacity-100 cursor-grab shrink-0 -ml-1 transition-opacity" style="color: var(--text-muted);" title="拖动调整顺序">
                  <GripVertical class="w-4 h-4" />
                </div>

                <!-- Habit Info (Clickable to open drawer) -->
                <button
                  type="button"
                  class="flex-1 min-w-0 text-left cursor-pointer space-y-1"
                  onclick={() => (app.habitDrawer = { mode: 'edit', id: h.id })}
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="text-[14.5px] font-medium truncate" style="color: var(--text-primary);">
                      {h.name}
                    </span>
                    {#if !scheduled}
                      <span class="text-[10.5px] px-1.5 py-0.5 rounded shrink-0" style="background: var(--bg-subtle); color: var(--text-muted);">
                        今日休息
                      </span>
                    {:else if skipped}
                      <span class="text-[10.5px] px-1.5 py-0.5 rounded shrink-0" style="background: var(--warning-soft); color: var(--warning);">
                        已请假
                      </span>
                    {/if}
                  </div>

                  <div class="flex items-center flex-wrap gap-x-2.5 gap-y-0.5 text-[12px]" style="color: var(--text-muted);">
                    {#if streak > 0}
                      <span class="inline-flex items-center gap-1 font-mono-num" style="color: {streak >= 7 ? 'var(--warning)' : 'var(--text-secondary)'};">
                        <Flame class="w-3 h-3" /> 连续 {streak} 天
                      </span>
                    {:else}
                      <span>尚未连击</span>
                    {/if}
                    <span class="font-mono-num" style="color: {weekHits >= weekDenom ? 'var(--success)' : 'var(--text-muted)'};">
                      本周 {weekHits}/{weekDenom}
                    </span>
                    <span class="font-mono-num">累计 {h.marks.length} 天</span>
                    {#if focusMins > 0}
                      <span class="font-mono-num" style="color: var(--accent);">专注 {formatFocusHours(focusMins)}</span>
                    {/if}
                  </div>

                  {#if todayNote}
                    <div class="text-[12px] truncate pt-0.5" style="color: var(--text-secondary);">
                      「{todayNote}」
                    </div>
                  {/if}
                </button>

                <!-- Mobile-only top-right primary check-in CTA -->
                <div class="md:hidden shrink-0">
                  {#if target > 1}
                    <div class="flex items-center rounded-lg overflow-hidden border" style="border-color: {done ? 'rgba(52,211,153,0.4)' : 'var(--border-default)'}; background: {done ? 'var(--success-soft)' : 'var(--bg-subtle)'};">
                      <button
                        type="button"
                        disabled={count <= 0}
                        class="w-8 h-9 flex items-center justify-center disabled:opacity-30 cursor-pointer"
                        onclick={() => app.stepHabitCount(h.id, todayKey, -1)}
                      >
                        <Minus class="w-3.5 h-3.5" />
                      </button>
                      <span class="px-1 min-w-[38px] text-center font-mono-num text-[12.5px] font-medium" style="color: {done ? 'var(--success)' : 'var(--text-primary)'};">
                        {count}/{target}
                      </span>
                      <button
                        type="button"
                        class="w-8 h-9 flex items-center justify-center cursor-pointer"
                        style="background: {isNext ? 'var(--accent)' : 'transparent'}; color: {isNext ? 'var(--on-accent)' : 'var(--text-primary)'};"
                        onclick={() => app.stepHabitCount(h.id, todayKey, 1)}
                      >
                        <Plus class="w-3.5 h-3.5" />
                      </button>
                    </div>
                  {:else}
                    <button
                      type="button"
                      class="w-[82px] h-9 rounded-lg text-[13px] font-medium flex items-center justify-center gap-1 transition-all cursor-pointer"
                      style="
                        background: {done ? 'var(--success-soft)' : isNext ? 'var(--accent)' : 'var(--bg-subtle)'};
                        color: {done ? 'var(--success)' : isNext ? 'var(--on-accent)' : 'var(--text-primary)'};
                        border: 1px solid {done ? 'rgba(52, 211, 153, 0.35)' : isNext ? 'transparent' : 'var(--border-default)'};
                      "
                      onclick={() => app.toggleHabitDay(h.id, todayKey)}
                    >
                      {#if done}<Check class="w-3.5 h-3.5" strokeWidth={2.5} /> 已打{:else}打卡{/if}
                    </button>
                  {/if}
                </div>
              </div>

              <!-- Desktop Hover Quick Actions -->
              <div class="hidden md:group-hover:flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  class="btn-ghost w-7.5 h-7.5 flex items-center justify-center cursor-pointer"
                  title="开始专注"
                  onclick={async () => {
                    await app.startFocus('countdown', app.prefs?.focus_default_mins ?? 25, {
                      kind: 'habit',
                      id: h.id,
                      title: h.name,
                    });
                    app.focusPopoverOpen = true;
                  }}
                >
                  <Timer class="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  class="btn-ghost w-7.5 h-7.5 flex items-center justify-center cursor-pointer"
                  style={todayNote ? 'color: var(--accent);' : ''}
                  title="今日微备注"
                  onclick={() => startEditNote(h)}
                >
                  <MessageSquare class="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  class="btn-ghost w-7.5 h-7.5 flex items-center justify-center cursor-pointer"
                  title={skipped ? '取消今日休息' : '今日休息（不断连）'}
                  onclick={() => app.toggleHabitSkip(h.id, todayKey)}
                >
                  <Coffee class="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  class="btn-ghost w-7.5 h-7.5 flex items-center justify-center cursor-pointer"
                  title="结束习惯（保留历史）"
                  onclick={() => app.archiveHabit(h.id)}
                >
                  <Archive class="w-3.5 h-3.5" />
                </button>
              </div>

              <!-- 7-Day Interactive Strip + Mobile Action Icons -->
              <div class="flex items-center justify-between md:justify-end gap-1.5 sm:gap-2 pt-2 md:pt-0 border-t md:border-t-0 shrink-0" style="border-color: var(--border-subtle);">
                <div class="flex items-center gap-1 sm:gap-1.5">
                  {#each weekDays as wd, wIdx}
                    {const key = $derived(toDateStr(wd))}
                    {const isFuture = $derived(key > todayKey)}
                    {const hit = $derived(habitHit(h, key))}
                    {const daySkip = $derived(habitIsSkipped(h, key))}
                    {const isToday = $derived(key === todayKey)}
                    {const dayCnt = $derived(habitCountOn(h, key))}
                    <div class="flex flex-col items-center gap-0.5">
                      <span class="md:hidden text-[9.5px]" style="color: {isToday ? 'var(--accent)' : 'var(--text-muted)'};">
                        {WEEKDAY_CN[wIdx]}
                      </span>
                      <button
                        type="button"
                        disabled={isFuture}
                        class="w-6.5 h-6.5 sm:w-7 sm:h-7 md:w-6 md:h-6 rounded-md flex items-center justify-center text-[10px] font-mono-num transition-all cursor-pointer disabled:opacity-25 disabled:cursor-default"
                        style="
                          background: {hit ? (isToday ? 'var(--success)' : 'var(--accent)') : daySkip ? 'var(--warning-soft)' : 'var(--bg-subtle)'};
                          color: {hit ? '#fff' : daySkip ? 'var(--warning)' : 'var(--text-muted)'};
                          outline: {isToday && !hit ? '1.5px solid var(--accent)' : 'none'};
                          outline-offset: -1px;
                        "
                        title="{key}{hit ? ` · 已完成 (${dayCnt}/${target})` : daySkip ? ' · 休息日' : isFuture ? ' · 未来' : ' · 点击补打卡'}"
                        onclick={() => {
                          if (!isFuture) app.toggleHabitDay(h.id, key);
                        }}
                      >
                        {#if hit}
                          <Check class="w-3 h-3" strokeWidth={2.7} />
                        {:else if daySkip}
                          ·
                        {:else if dayCnt > 0 && target > 1}
                          {dayCnt}
                        {/if}
                      </button>
                    </div>
                  {/each}
                </div>

                <!-- Mobile visible touch actions (no hover dependency!) -->
                <div class="flex md:hidden items-center gap-0.5 pt-3">
                  <button
                    type="button"
                    class="btn-ghost w-7.5 h-7.5 flex items-center justify-center cursor-pointer"
                    aria-label="今日微备注"
                    style={todayNote ? 'color: var(--accent);' : ''}
                    onclick={() => startEditNote(h)}
                  >
                    <MessageSquare class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    class="btn-ghost w-7.5 h-7.5 flex items-center justify-center cursor-pointer"
                    aria-label="更多操作"
                    onclick={(e) => handleHabitContextMenu(e, h)}
                  >
                    <MoreHorizontal class="w-4 h-4" />
                  </button>
                </div>
              </div>

              <!-- Desktop Right Check-in / Counter Control (Fixed width 108px so all rows align cleanly!) -->
              <div class="hidden md:flex w-[108px] items-center justify-end shrink-0">
                {#if target > 1}
                  <div class="flex items-center rounded-lg overflow-hidden border" style="border-color: {done ? 'rgba(52,211,153,0.4)' : 'var(--border-default)'}; background: {done ? 'var(--success-soft)' : 'var(--bg-subtle)'};">
                    <button
                      type="button"
                      disabled={count <= 0}
                      class="w-7.5 h-8.5 flex items-center justify-center hover:bg-white/10 disabled:opacity-30 cursor-pointer"
                      title="减 1 次"
                      onclick={() => app.stepHabitCount(h.id, todayKey, -1)}
                    >
                      <Minus class="w-3.5 h-3.5" />
                    </button>
                    <span
                      class="px-1.5 min-w-[44px] text-center font-mono-num text-[12.5px] font-medium"
                      style="color: {done ? 'var(--success)' : 'var(--text-primary)'};"
                    >
                      {count}/{target}
                    </span>
                    <button
                      type="button"
                      class="w-7.5 h-8.5 flex items-center justify-center cursor-pointer transition-colors"
                      style="background: {isNext ? 'var(--accent)' : 'transparent'}; color: {isNext ? 'var(--on-accent)' : 'var(--text-primary)'};"
                      title="加 1 次"
                      onclick={() => app.stepHabitCount(h.id, todayKey, 1)}
                    >
                      <Plus class="w-3.5 h-3.5" />
                    </button>
                  </div>
                {:else}
                  <button
                    type="button"
                    class="w-[96px] h-8.5 rounded-lg text-[13px] font-medium flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                    style="
                      background: {done ? 'var(--success-soft)' : isNext ? 'var(--accent)' : 'var(--bg-subtle)'};
                      color: {done ? 'var(--success)' : isNext ? 'var(--on-accent)' : 'var(--text-primary)'};
                      border: 1px solid {done ? 'rgba(52, 211, 153, 0.35)' : isNext ? 'transparent' : 'var(--border-default)'};
                    "
                    onclick={() => app.toggleHabitDay(h.id, todayKey)}
                  >
                    {#if done}
                      <Check class="w-3.5 h-3.5" strokeWidth={2.5} /> 已打卡
                    {:else}
                      打卡
                    {/if}
                  </button>
                {/if}
              </div>
            </div>

            <!-- Inline Today Note Editor -->
            {#if noteEditingId === h.id}
              <div class="px-3.5 md:px-4 pb-3 pt-2 flex items-center gap-2 border-t" style="border-color: var(--border-subtle);">
                <input
                  type="text"
                  enterkeyhint="done"
                  bind:value={noteDraft}
                  placeholder={app.isMobile ? '记录今天的一句话心得（清空即删除）...' : '记录今天的一句话心得（回车保存，清空即删除）...'}
                  class="input-base flex-1 min-w-0 h-8 px-2.5 text-[12.5px]"
                  onkeydown={(e) => {
                    if (e.key === 'Enter') saveNote(h.id);
                    if (e.key === 'Escape') noteEditingId = null;
                  }}
                />
                <button type="button" class="btn-primary h-8 px-3 text-[12px] shrink-0 whitespace-nowrap cursor-pointer" onclick={() => saveNote(h.id)}>保存</button>
                <button type="button" class="btn-ghost h-8 px-2 text-[12px] shrink-0 whitespace-nowrap cursor-pointer" onclick={() => (noteEditingId = null)}>取消</button>
              </div>
            {/if}
          </div>
        {/each}
      </div>

      <!-- Compact 30-Day Consistency Matrix -->
      <section class="surface-card p-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[12.5px] font-medium" style="color: var(--text-secondary);">近 30 天节律</span>
          <span class="text-[11px] md:text-[11.5px]" style="color: var(--text-muted);">
            {app.isMobile ? '右下角为今天 · 点击看详情' : '最右一格为今天 · 悬停看详情'}
          </span>
        </div>

        <!-- Mobile: 15×2 full-width grid per habit (All 30 days visible with zero clipping!) -->
        <div class="md:hidden space-y-3">
          {#each activeHabits as h (h.id)}
            {const hit30 = $derived(recent30.filter((d) => habitHit(h, toDateStr(d))).length)}
            <div class="space-y-1.5">
              <div class="flex items-center justify-between gap-2 text-[12.5px]">
                <span class="truncate font-medium" style="color: var(--text-secondary);">{h.name}</span>
                <span class="text-[11px] font-mono-num shrink-0" style="color: var(--text-muted);">
                  近30天 {hit30}/30
                </span>
              </div>
              <div class="grid grid-cols-[repeat(15,minmax(0,1fr))] gap-1">
                {#each recent30 as d}
                  {const key = $derived(toDateStr(d))}
                  {const hit = $derived(habitHit(h, key))}
                  {const skip = $derived(habitIsSkipped(h, key))}
                  {const isToday = $derived(key === todayKey)}
                  {const cnt = $derived(habitCountOn(h, key))}
                  {const nt = $derived(h.notes?.[key])}
                  {const isSel = $derived(selected30Day?.habitId === h.id && selected30Day?.key === key)}
                  <button
                    type="button"
                    class="aspect-square rounded-[3px] transition-transform active:scale-95 cursor-pointer"
                    aria-label="{h.name} {key}"
                    style="
                      background: {hit ? (isToday ? 'var(--success)' : 'var(--accent)') : skip ? 'var(--warning-soft)' : 'var(--heat-0)'};
                      outline: {isSel ? '1.5px solid var(--text-primary)' : isToday ? '1.5px solid var(--accent-ring)' : 'none'};
                    "
                    onclick={() => {
                      if (isSel) {
                        selected30Day = null;
                      } else {
                        selected30Day = {
                          habitId: h.id,
                          habitName: h.name,
                          key,
                          hit,
                          skip,
                          cnt,
                          target: Math.max(1, h.daily_target || 1),
                          note: nt,
                        };
                      }
                    }}
                  ></button>
                {/each}
              </div>
            </div>
          {/each}

          {#if selected30Day}
            <div
              class="rounded-lg px-3 py-2 text-[12px] flex items-start justify-between gap-2 anim-fade"
              style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);"
            >
              <div class="min-w-0 space-y-0.5">
                <div class="flex items-center flex-wrap gap-x-2 gap-y-0.5">
                  <span class="font-mono-num font-semibold">{selected30Day.key}</span>
                  <span class="truncate" style="color: var(--text-secondary);">{selected30Day.habitName}</span>
                  <span style="color: {selected30Day.hit ? 'var(--success)' : selected30Day.skip ? 'var(--warning)' : 'var(--text-muted)'};">
                    {selected30Day.hit
                      ? `已打卡${selected30Day.target > 1 ? ` (${selected30Day.cnt}/${selected30Day.target})` : ''}`
                      : selected30Day.skip
                        ? '休息日'
                        : '未打卡'}
                  </span>
                </div>
                {#if selected30Day.note}
                  <div class="text-[11.5px]" style="color: var(--text-secondary);">「{selected30Day.note}」</div>
                {/if}
              </div>
              <button
                type="button"
                class="btn-ghost w-5.5 h-5.5 flex items-center justify-center shrink-0 cursor-pointer"
                onclick={() => (selected30Day = null)}
              >
                <X class="w-3.5 h-3.5" />
              </button>
            </div>
          {/if}
        </div>

        <!-- Desktop: Crisp single-row 30-day strip -->
        <div class="hidden md:block space-y-2.5 overflow-x-auto no-scrollbar">
          {#each activeHabits as h (h.id)}
            <div class="flex items-center justify-between gap-3 min-w-[540px]">
              <span class="text-[12.5px] truncate w-36 shrink-0" style="color: var(--text-secondary);">{h.name}</span>
              <div class="flex items-center gap-1 flex-1 justify-end">
                {#each recent30 as d}
                  {const key = $derived(toDateStr(d))}
                  {const hit = $derived(habitHit(h, key))}
                  {const skip = $derived(habitIsSkipped(h, key))}
                  {const isToday = $derived(key === todayKey)}
                  {const cnt = $derived(habitCountOn(h, key))}
                  {const nt = $derived(h.notes?.[key])}
                  <div
                    class="w-3.5 h-3.5 rounded-[3px] transition-transform hover:scale-125"
                    style="
                      background: {hit ? (isToday ? 'var(--success)' : 'var(--accent)') : skip ? 'var(--warning-soft)' : 'var(--heat-0)'};
                      outline: {isToday ? '1px solid var(--accent-ring)' : 'none'};
                    "
                    title="{key}{hit ? ` · 已打卡${h.daily_target > 1 ? ` (${cnt}/${h.daily_target})` : ''}` : skip ? ' · 休息日' : ' · 未打卡'}{nt ? `\n备注：${nt}` : ''}"
                  ></div>
                {/each}
              </div>
            </div>
          {/each}
        </div>
      </section>
    {/if}

    <!-- Collapsible Archived Habits -->
    {#if archivedHabits.length > 0}
      <section class="pt-1">
        <button
          type="button"
          class="flex items-center gap-1.5 text-[12.5px] font-medium cursor-pointer mb-2"
          style="color: var(--text-muted);"
          onclick={() => (showArchived = !showArchived)}
        >
          {#if showArchived}<ChevronDown class="w-4 h-4" />{:else}<ChevronRight class="w-4 h-4" />{/if}
          <span>已结束 ({archivedHabits.length})</span>
        </button>

        {#if showArchived}
          <div class="space-y-1.5">
            {#each archivedHabits as h (h.id)}
              <div class="surface-card px-4 py-2.5 flex items-center justify-between" style="opacity: 0.8;">
                <div class="min-w-0">
                  <div class="text-[13.5px] font-medium truncate" style="color: var(--text-secondary);">{h.name}</div>
                  <div class="text-[11.5px] font-mono-num" style="color: var(--text-muted);">
                    累计 {h.marks.length} 天 {#if h.ended}· 结束于 {h.ended}{/if}
                  </div>
                </div>
                <button
                  type="button"
                  class="btn-outline h-7.5 px-2.5 text-[12px] flex items-center gap-1 cursor-pointer"
                  onclick={() => app.resumeHabit(h.id)}
                >
                  <RotateCcw class="w-3 h-3" /> 恢复
                </button>
              </div>
            {/each}
          </div>
        {/if}
      </section>
    {/if}
  </div>
</div>
