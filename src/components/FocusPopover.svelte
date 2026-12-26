<script lang="ts">
  import {
    Check,
    CheckCircle2,
    ChevronLeft,
    ChevronRight,
    Coffee,
    Flame,
    ListTodo,
    Minus,
    Pause,
    Play,
    Plus,
    Search,
    Sparkles,
    Square,
    Timer,
    X,
  } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import {
    formatDurationSecs,
    habitHit,
    habitStreak,
    humanTaskSpan,
    taskPriority,
  } from '../lib/date';
  import { matchQuery } from '../lib/search';

  type IdleMode = 'countdown' | 'stopwatch' | 'break';

  let customMins = $state(25);
  let breakMins = $state(5);
  let idleMode = $state<IdleMode>('countdown');
  let selectedTargetKey = $state('free');
  let pickingTarget = $state(false);
  let targetTab = $state<'all' | 'habit' | 'task'>('all');
  let targetQuery = $state('');

  const today = $derived(app.todayDate);
  const todayKey = $derived(app.todayKey);

  let focus = $derived(app.focus);
  let activeHabits = $derived(app.habits.filter((h) => !h.archived).sort((a, b) => a.order - b.order));
  let openTasks = $derived(app.tasks.filter((t) => !t.done).sort((a, b) => a.order - b.order));

  $effect(() => {
    if (app.focusPopoverOpen && focus) {
      pickingTarget = false;
      targetTab = 'all';
      targetQuery = '';
      customMins = app.prefs?.focus_default_mins ?? 25;
      if (focus.target.kind === 'habit' && focus.target.id != null) {
        selectedTargetKey = `habit:${focus.target.id}`;
      } else if (focus.target.kind === 'task' && focus.target.id != null) {
        selectedTargetKey = `task:${focus.target.id}`;
      } else {
        selectedTargetKey = 'free';
      }
    }
  });

  function resolveTarget(key = selectedTargetKey): { kind: 'free' | 'task' | 'habit'; id: number | null; title: string } {
    if (key.startsWith('habit:')) {
      const id = Number(key.slice(6));
      const h = activeHabits.find((x) => x.id === id);
      if (h) return { kind: 'habit', id: h.id, title: h.name };
    } else if (key.startsWith('task:')) {
      const id = Number(key.slice(5));
      const t = openTasks.find((x) => x.id === id);
      if (t) return { kind: 'task', id: t.id, title: t.title };
    }
    return { kind: 'free', id: null, title: '自由专注' };
  }

  let currentTarget = $derived(resolveTarget(selectedTargetKey));

  let filteredHabits = $derived.by(() => {
    if (targetTab === 'task') return [];
    const q = targetQuery.trim();
    if (!q) return activeHabits;
    return activeHabits.filter((h) => matchQuery(q, h.name) > 0);
  });

  let filteredTasks = $derived.by(() => {
    if (targetTab === 'habit') return [];
    const q = targetQuery.trim();
    const list = q ? openTasks.filter((t) => matchQuery(q, t.title, t.notes) > 0) : openTasks;
    return list.slice(0, 30);
  });

  let showFreeOption = $derived(targetTab === 'all' && (!targetQuery.trim() || matchQuery(targetQuery.trim(), '自由专注 独立记账 free') > 0));
  let totalTargetCount = $derived(activeHabits.length + openTasks.length);

  async function selectTarget(key: string) {
    selectedTargetKey = key;
    const target = resolveTarget(key);
    await app.setFocusTarget(target);
    pickingTarget = false;
  }

  async function startMode(mode: 'countdown' | 'stopwatch' | 'break', mins: number) {
    const target = mode === 'break' ? { kind: 'free' as const, id: null, title: '短休' } : resolveTarget();
    await app.startFocus(mode, mins, target);
  }

  function stepCustomMins(delta: number) {
    const cur = Number(customMins) || 25;
    customMins = Math.max(1, Math.min(180, cur + delta));
  }

  let progressPct = $derived.by(() => {
    if (!focus || focus.mode === 'stopwatch' || focus.total_secs <= 0) return 0;
    return Math.min(100, Math.round((focus.elapsed_secs / focus.total_secs) * 100));
  });

  let readout = $derived.by(() => {
    if (!focus) return '25:00';
    if (focus.phase === 'idle') {
      if (idleMode === 'stopwatch') return '00:00';
      if (idleMode === 'break') return `${String(breakMins).padStart(2, '0')}:00`;
      return `${String(Math.max(1, Math.min(180, Number(customMins) || 25))).padStart(2, '0')}:00`;
    }
    return focus.mode === 'stopwatch'
      ? formatDurationSecs(focus.elapsed_secs)
      : formatDurationSecs(focus.remaining_secs);
  });

  let stageAura = $derived.by(() => {
    if (!focus) return 'rgba(124, 111, 247, 0.14)';
    if (focus.phase === 'finished' || (focus.phase === 'idle' && idleMode === 'break') || focus.mode === 'break') {
      return 'rgba(52, 211, 153, 0.14)';
    }
    if (focus.phase === 'paused') return 'rgba(251, 191, 36, 0.14)';
    return 'rgba(124, 111, 247, 0.16)';
  });

  let modeLabel = $derived.by(() => {
    if (!focus) return '番茄倒计时';
    if (focus.phase === 'idle') {
      return idleMode === 'countdown' ? '番茄倒计时' : idleMode === 'stopwatch' ? '自由正计时' : '短休恢复';
    }
    return focus.mode === 'break' ? '短休恢复中' : focus.mode === 'stopwatch' ? '正计时进行中' : '倒计时专注中';
  });
</script>

{#if app.focusPopoverOpen && focus}
  <!-- Backdrop (Dimmed & blurred on mobile; transparent click-catcher on desktop) -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-40 bg-black/55 backdrop-blur-[3px] md:bg-transparent md:backdrop-blur-none anim-fade"
    onclick={() => (app.focusPopoverOpen = false)}
  ></div>

  <div
    class="fixed inset-x-0 bottom-0 md:inset-x-auto md:bottom-14 z-50 w-full md:w-[360px] rounded-t-2xl md:rounded-2xl border-t md:border p-4 md:p-4 space-y-3.5 anim-sheet md:anim-pop safe-bottom {app.prefs?.sidebar_collapsed ? 'md:left-[70px]' : 'md:left-4'}"
    style="background: var(--bg-elevated); border-color: var(--border-default); box-shadow: var(--shadow-lg);"
  >
    <!-- Mobile Sheet Grab Handle -->
    <div class="md:hidden w-10 h-1 rounded-full mx-auto -mt-1 mb-0.5" style="background: var(--border-strong);"></div>

    {#if pickingTarget}
      <!-- ═══════════════════════════════════════════════════
           Beautified Custom Focus Target Picker (No native <select>!)
           ═══════════════════════════════════════════════════ -->
      <div class="space-y-3 anim-fade">
        <div class="flex items-center justify-between gap-2">
          <button
            type="button"
            class="btn-ghost h-8 px-2 -ml-1 text-[13px] font-medium flex items-center gap-1 cursor-pointer"
            style="color: var(--text-primary);"
            onclick={() => (pickingTarget = false)}
          >
            <ChevronLeft class="w-4 h-4" />
            <span>选择专注目标</span>
          </button>
          <button
            type="button"
            class="btn-ghost w-7.5 h-7.5 flex items-center justify-center cursor-pointer"
            aria-label="关闭"
            onclick={() => (app.focusPopoverOpen = false)}
          >
            <X class="w-4 h-4" />
          </button>
        </div>

        <!-- Category Tabs (shown when both habits/tasks exist or any items exist) -->
        {#if totalTargetCount > 0}
          <div class="grid grid-cols-3 gap-1 p-1 rounded-xl" style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);">
            {#each [['all', '全部'], ['habit', `习惯 (${activeHabits.length})`], ['task', `任务 (${openTasks.length})`]] as [k, lbl]}
              {const active = $derived(targetTab === k)}
              <button
                type="button"
                class="h-7.5 rounded-lg text-[12px] font-medium cursor-pointer transition-colors"
                style="
                  background: {active ? 'var(--bg-card)' : 'transparent'};
                  color: {active ? 'var(--text-primary)' : 'var(--text-muted)'};
                "
                onclick={() => (targetTab = k as typeof targetTab)}
              >
                {lbl}
              </button>
            {/each}
          </div>
        {/if}

        <!-- Optional Quick Filter when list is large -->
        {#if totalTargetCount > 5}
          <div class="relative">
            <Search class="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" style="color: var(--text-muted);" />
            <input
              type="text"
              bind:value={targetQuery}
              placeholder="搜索习惯或任务..."
              class="input-base w-full h-9 pl-8.5 pr-8 text-[13px]"
            />
            {#if targetQuery}
              <button
                type="button"
                class="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                style="color: var(--text-muted);"
                onclick={() => (targetQuery = '')}
              >
                <X class="w-3.5 h-3.5" />
              </button>
            {/if}
          </div>
        {/if}

        <!-- Target Options List -->
        <div class="max-h-[48dvh] md:max-h-[320px] overflow-y-auto space-y-3 pr-0.5">
          {#if showFreeOption}
            <div class="space-y-1.5">
              <div class="text-[11px] font-medium px-1" style="color: var(--text-muted);">自由模式</div>
              <button
                type="button"
                class="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left cursor-pointer transition-all"
                style="
                  background: {selectedTargetKey === 'free' ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
                  border: 1px solid {selectedTargetKey === 'free' ? 'var(--accent-ring)' : 'var(--border-subtle)'};
                "
                onclick={() => selectTarget('free')}
              >
                <div class="flex items-center gap-2.5 min-w-0">
                  <span
                    class="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                    style="background: var(--accent-soft); color: var(--accent);"
                  >
                    <Sparkles class="w-4 h-4" />
                  </span>
                  <div class="min-w-0">
                    <div class="text-[13.5px] font-medium truncate" style="color: var(--text-primary);">自由专注</div>
                    <div class="text-[11.5px] truncate" style="color: var(--text-muted);">不绑定具体项，独立计入专注账本</div>
                  </div>
                </div>
                <span
                  class="w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-colors"
                  style="
                    background: {selectedTargetKey === 'free' ? 'var(--accent)' : 'transparent'};
                    border: 1.5px solid {selectedTargetKey === 'free' ? 'var(--accent)' : 'var(--border-strong)'};
                    color: var(--on-accent);
                  "
                >
                  {#if selectedTargetKey === 'free'}<Check class="w-3 h-3" strokeWidth={3} />{/if}
                </span>
              </button>
            </div>
          {/if}

          {#if filteredHabits.length > 0}
            <div class="space-y-1.5">
              <div class="text-[11px] font-medium px-1" style="color: var(--text-muted);">习惯打卡</div>
              {#each filteredHabits as h (h.id)}
                {const key = $derived(`habit:${h.id}`)}
                {const active = $derived(selectedTargetKey === key)}
                {const done = $derived(habitHit(h, todayKey))}
                {const streak = $derived(habitStreak(h, today))}
                <button
                  type="button"
                  class="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left cursor-pointer transition-all"
                  style="
                    background: {active ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
                    border: 1px solid {active ? 'var(--accent-ring)' : 'var(--border-subtle)'};
                  "
                  onclick={() => selectTarget(key)}
                >
                  <div class="flex items-center gap-2.5 min-w-0">
                    <span
                      class="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                      style="background: var(--success-soft); color: var(--success);"
                    >
                      <CheckCircle2 class="w-4 h-4" />
                    </span>
                    <div class="min-w-0">
                      <div class="text-[13.5px] font-medium truncate" style="color: var(--text-primary);">{h.name}</div>
                      <div class="flex items-center gap-2 text-[11.5px] mt-0.5" style="color: var(--text-muted);">
                        <span style="color: {done ? 'var(--success)' : 'var(--text-muted)'};">
                          {done ? '今日已打' : '完成后自动打卡'}
                        </span>
                        {#if streak > 0}
                          <span class="inline-flex items-center gap-0.5 font-mono-num" style="color: var(--warning);">
                            <Flame class="w-3 h-3" /> {streak}天
                          </span>
                        {/if}
                      </div>
                    </div>
                  </div>
                  <span
                    class="w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-colors"
                    style="
                      background: {active ? 'var(--accent)' : 'transparent'};
                      border: 1.5px solid {active ? 'var(--accent)' : 'var(--border-strong)'};
                      color: var(--on-accent);
                    "
                  >
                    {#if active}<Check class="w-3 h-3" strokeWidth={3} />{/if}
                  </span>
                </button>
              {/each}
            </div>
          {/if}

          {#if filteredTasks.length > 0}
            <div class="space-y-1.5">
              <div class="text-[11px] font-medium px-1" style="color: var(--text-muted);">未完成任务</div>
              {#each filteredTasks as t (t.id)}
                {const key = $derived(`task:${t.id}`)}
                {const active = $derived(selectedTargetKey === key)}
                {const span = $derived(humanTaskSpan(t))}
                {const prio = $derived(taskPriority(t))}
                <button
                  type="button"
                  class="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left cursor-pointer transition-all"
                  style="
                    background: {active ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
                    border: 1px solid {active ? 'var(--accent-ring)' : 'var(--border-subtle)'};
                  "
                  onclick={() => selectTarget(key)}
                >
                  <div class="flex items-center gap-2.5 min-w-0">
                    <span
                      class="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                      style="background: var(--accent-soft); color: var(--accent);"
                    >
                      <ListTodo class="w-4 h-4" />
                    </span>
                    <div class="min-w-0">
                      <div class="text-[13.5px] font-medium truncate" style="color: var(--text-primary);">{t.title}</div>
                      <div class="flex items-center gap-1.5 text-[11.5px] mt-0.5" style="color: var(--text-muted);">
                        {#if prio === '高'}
                          <span style="color: var(--danger);">高优先</span>
                        {:else if prio === '中'}
                          <span style="color: var(--warning);">中优先</span>
                        {/if}
                        {#if span}
                          <span class="font-mono-num">{span}</span>
                        {:else if !prio}
                          <span>累计任务专注时长</span>
                        {/if}
                      </div>
                    </div>
                  </div>
                  <span
                    class="w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-colors"
                    style="
                      background: {active ? 'var(--accent)' : 'transparent'};
                      border: 1.5px solid {active ? 'var(--accent)' : 'var(--border-strong)'};
                      color: var(--on-accent);
                    "
                  >
                    {#if active}<Check class="w-3 h-3" strokeWidth={3} />{/if}
                  </span>
                </button>
              {/each}
            </div>
          {/if}

          {#if !showFreeOption && filteredHabits.length === 0 && filteredTasks.length === 0}
            <div class="py-8 text-center text-[12.5px]" style="color: var(--text-muted);">
              没有匹配的专注目标
            </div>
          {/if}
        </div>
      </div>
    {:else}
      <!-- ═══════════════════════════════════════════════════
           Main Beautified Focus Timer View
           ═══════════════════════════════════════════════════ -->
      <!-- Header -->
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <span
            class="w-7 h-7 rounded-lg flex items-center justify-center"
            style="background: var(--accent-soft); color: var(--accent);"
          >
            <Timer class="w-4 h-4" />
          </span>
          <span class="text-[14.5px] font-semibold tracking-tight">专注计时器</span>
          {#if focus.phase === 'running'}
            <span class="text-[11px] px-2 py-0.5 rounded-full font-medium inline-flex items-center gap-1" style="background: var(--accent-soft); color: var(--accent);">
              <span class="w-1.5 h-1.5 rounded-full animate-pulse" style="background: var(--accent);"></span>
              进行中
            </span>
          {:else if focus.phase === 'paused'}
            <span class="text-[11px] px-2 py-0.5 rounded-full font-medium" style="background: var(--warning-soft); color: var(--warning);">
              已暂停
            </span>
          {:else if focus.phase === 'finished'}
            <span class="text-[11px] px-2 py-0.5 rounded-full font-medium" style="background: var(--success-soft); color: var(--success);">
              已完成
            </span>
          {/if}
        </div>
        <button
          type="button"
          class="btn-ghost w-7.5 h-7.5 flex items-center justify-center cursor-pointer"
          aria-label="关闭"
          onclick={() => (app.focusPopoverOpen = false)}
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <!-- Beautified Target Selector Trigger Card -->
      {#if !(focus.phase === 'idle' && idleMode === 'break')}
        <button
          type="button"
          class="w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-left cursor-pointer transition-all hover:brightness-105"
          style="background: var(--bg-subtle); border: 1px solid var(--border-default);"
          onclick={() => (pickingTarget = true)}
        >
          <div class="flex items-center gap-2.5 min-w-0">
            {#if currentTarget.kind === 'habit'}
              <span class="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style="background: var(--success-soft); color: var(--success);">
                <CheckCircle2 class="w-4 h-4" />
              </span>
            {:else if currentTarget.kind === 'task'}
              <span class="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style="background: var(--accent-soft); color: var(--accent);">
                <ListTodo class="w-4 h-4" />
              </span>
            {:else}
              <span class="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style="background: var(--accent-soft); color: var(--accent);">
                <Sparkles class="w-4 h-4" />
              </span>
            {/if}
            <div class="min-w-0">
              <div class="text-[11px]" style="color: var(--text-muted);">
                {currentTarget.kind === 'habit' ? '专注习惯 · 完成后自动累计' : currentTarget.kind === 'task' ? '专注任务 · 完成后自动累计' : '专注目标 · 独立记账'}
              </div>
              <div class="text-[13.5px] font-medium truncate" style="color: var(--text-primary);">
                {currentTarget.title}
              </div>
            </div>
          </div>
          <span class="flex items-center gap-0.5 text-[12px] shrink-0 pl-1" style="color: var(--accent);">
            <span>切换</span>
            <ChevronRight class="w-3.5 h-3.5" />
          </span>
        </button>
      {/if}

      <!-- Ambient Timer Readout Stage -->
      <div
        class="relative rounded-2xl px-4 py-5 text-center space-y-2 overflow-hidden"
        style="
          background: radial-gradient(circle at 50% 0%, {stageAura}, transparent 72%), var(--bg-card);
          border: 1px solid var(--border-subtle);
        "
      >
        <div class="text-[11px] font-medium tracking-wide" style="color: var(--text-muted);">
          {modeLabel}
        </div>
        <div class="font-mono-num text-[44px] leading-none font-semibold tracking-tight" style="color: var(--text-primary);">
          {readout}
        </div>
        <div class="text-[12px] truncate" style="color: var(--text-secondary);">
          {#if focus.phase === 'finished'}
            刚刚完成 {focus.last_completed_mins} 分钟「{focus.target.title}」
          {:else if focus.phase === 'idle' && idleMode === 'break'}
            离开屏幕伸展一下，恢复专注状态
          {:else if focus.phase === 'idle' && idleMode === 'stopwatch'}
            正向计时 · 随时结算并计入账本
          {:else}
            {focus.phase === 'idle' ? currentTarget.title : focus.target.title}
          {/if}
        </div>
        {#if focus.phase === 'running' || focus.phase === 'paused'}
          <div class="pt-1.5">
            <div class="w-full h-1.5 rounded-full overflow-hidden" style="background: var(--border-subtle);">
              <div
                class="h-full rounded-full transition-[width] duration-300"
                style="width: {focus.mode === 'stopwatch' ? 100 : progressPct}%; background: {focus.phase === 'paused' ? 'var(--warning)' : focus.mode === 'break' ? 'var(--success)' : 'var(--accent)'};"
              ></div>
            </div>
          </div>
        {/if}
      </div>

      <!-- Controls -->
      {#if focus.phase === 'running' || focus.phase === 'paused'}
        <div class="grid grid-cols-3 gap-2">
          <button
            type="button"
            class="btn-primary h-10 md:h-9 text-[13px] md:text-[12.5px] flex items-center justify-center gap-1.5 cursor-pointer"
            onclick={() => (focus.phase === 'running' ? app.pauseFocus() : app.resumeFocus())}
          >
            {#if focus.phase === 'running'}
              <Pause class="w-3.5 h-3.5" /> 暂停
            {:else}
              <Play class="w-3.5 h-3.5" /> 继续
            {/if}
          </button>
          <button
            type="button"
            class="btn-outline h-10 md:h-9 text-[13px] md:text-[12.5px] flex items-center justify-center gap-1 cursor-pointer"
            title="提前结算已专注时长"
            onclick={() => app.completeFocusEarly()}
          >
            <Check class="w-3.5 h-3.5" /> 结算
          </button>
          <button
            type="button"
            class="h-10 md:h-9 rounded-lg text-[13px] md:text-[12.5px] flex items-center justify-center gap-1 cursor-pointer transition-colors"
            style="background: var(--danger-soft); color: var(--danger);"
            onclick={() => app.cancelFocus()}
          >
            <Square class="w-3 h-3" /> 放弃
          </button>
        </div>
      {:else if focus.phase === 'finished'}
        <div class="flex flex-col gap-2">
          <div class="grid grid-cols-2 gap-2">
            <button
              type="button"
              class="btn-primary h-10 md:h-9 text-[13px] md:text-[12.5px] flex items-center justify-center gap-1.5 cursor-pointer"
              onclick={() => startMode('break', 5)}
            >
              <Coffee class="w-3.5 h-3.5" /> 短休 5 分钟
            </button>
            <button
              type="button"
              class="btn-outline h-10 md:h-9 text-[13px] md:text-[12.5px] flex items-center justify-center gap-1.5 cursor-pointer"
              onclick={() => startMode('countdown', customMins)}
            >
              <Play class="w-3.5 h-3.5" /> 再来一轮
            </button>
          </div>
          {#if focus.target.kind === 'task' && focus.target.id != null}
            <button
              type="button"
              class="h-9 rounded-lg text-[12.5px] font-medium cursor-pointer"
              style="background: var(--success-soft); color: var(--success);"
              onclick={async () => {
                if (focus?.target.id != null) await app.toggleTask(focus.target.id);
                await app.dismissFocusFinished();
              }}
            >
              顺手标记「{focus.target.title}」为已完成
            </button>
          {/if}
        </div>
      {:else}
        <!-- Clean Mode Segmented Tabs -->
        <div class="space-y-3">
          <div class="grid grid-cols-3 gap-1 p-1 rounded-xl" style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);">
            {#each [['countdown', '倒计时'], ['stopwatch', '正计时'], ['break', '短休']] as [m, lbl]}
              {const active = $derived(idleMode === m)}
              <button
                type="button"
                class="h-8 rounded-lg text-[12.5px] font-medium cursor-pointer transition-colors"
                style="
                  background: {active ? 'var(--bg-card)' : 'transparent'};
                  color: {active ? (m === 'break' ? 'var(--success)' : 'var(--text-primary)') : 'var(--text-muted)'};
                "
                onclick={() => (idleMode = m as IdleMode)}
              >
                {lbl}
              </button>
            {/each}
          </div>

          {#if idleMode === 'countdown'}
            <div class="grid grid-cols-4 gap-1.5">
              {#each [15, 25, 45, 60] as m}
                {const active = $derived(customMins === m)}
                <button
                  type="button"
                  class="h-8.5 rounded-lg text-[12.5px] font-mono-num font-medium transition-colors cursor-pointer"
                  style="
                    background: {active ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
                    color: {active ? 'var(--accent)' : 'var(--text-secondary)'};
                    border: 1px solid {active ? 'var(--accent-ring)' : 'var(--border-subtle)'};
                  "
                  onclick={() => (customMins = m)}
                >
                  {m}m
                </button>
              {/each}
            </div>

            <div class="flex items-center gap-2">
              <!-- Ergonomic Touch Stepper + Editable Minutes -->
              <div
                class="flex items-center rounded-lg overflow-hidden h-10 md:h-9 shrink-0"
                style="background: var(--bg-input); border: 1px solid var(--border-default);"
              >
                <button
                  type="button"
                  class="w-8.5 h-full flex items-center justify-center hover:bg-white/5 cursor-pointer"
                  aria-label="减少5分钟"
                  onclick={() => stepCustomMins(-5)}
                >
                  <Minus class="w-3.5 h-3.5" style="color: var(--text-secondary);" />
                </button>
                <div class="flex items-center">
                  <input
                    type="number"
                    min="1"
                    max="180"
                    bind:value={customMins}
                    class="w-11 bg-transparent border-0 outline-none text-[13.5px] font-mono-num font-medium text-center"
                    style="color: var(--text-primary);"
                  />
                  <span class="text-[11.5px] pr-1.5" style="color: var(--text-muted);">分</span>
                </div>
                <button
                  type="button"
                  class="w-8.5 h-full flex items-center justify-center hover:bg-white/5 cursor-pointer"
                  aria-label="增加5分钟"
                  onclick={() => stepCustomMins(5)}
                >
                  <Plus class="w-3.5 h-3.5" style="color: var(--text-secondary);" />
                </button>
              </div>

              <button
                type="button"
                class="btn-primary flex-1 h-10 md:h-9 px-4 text-[13.5px] md:text-[13px] flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                onclick={() => startMode('countdown', Math.max(1, Math.min(180, Number(customMins) || 25)))}
              >
                <Play class="w-3.5 h-3.5" /> 开始专注
              </button>
            </div>
          {:else if idleMode === 'stopwatch'}
            <button
              type="button"
              class="btn-primary w-full h-10 md:h-9 text-[13.5px] md:text-[13px] flex items-center justify-center gap-1.5 cursor-pointer"
              onclick={() => startMode('stopwatch', 25)}
            >
              <Play class="w-3.5 h-3.5" /> 开始正计时
            </button>
          {:else}
            <div class="grid grid-cols-3 gap-1.5">
              {#each [5, 10, 15] as m}
                {const active = $derived(breakMins === m)}
                <button
                  type="button"
                  class="h-8.5 rounded-lg text-[12.5px] font-mono-num font-medium transition-colors cursor-pointer"
                  style="
                    background: {active ? 'var(--success-soft)' : 'var(--bg-subtle)'};
                    color: {active ? 'var(--success)' : 'var(--text-secondary)'};
                    border: 1px solid {active ? 'rgba(52, 211, 153, 0.35)' : 'var(--border-subtle)'};
                  "
                  onclick={() => (breakMins = m)}
                >
                  {m} 分钟
                </button>
              {/each}
            </div>
            <button
              type="button"
              class="w-full h-10 md:h-9 rounded-lg text-[13.5px] md:text-[13px] font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-opacity hover:opacity-95"
              style="background: var(--success); color: #052e16;"
              onclick={() => startMode('break', breakMins)}
            >
              <Coffee class="w-3.5 h-3.5" /> 开始短休
            </button>
          {/if}
        </div>
      {/if}
    {/if}
  </div>
{/if}
