<script lang="ts">
  import { Check, Coffee, Pause, Play, Square, Target, Timer, X } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import { formatDurationSecs } from '../lib/date';

  let customMins = $state(25);
  let selectedTargetKey = $state('free');

  let focus = $derived(app.focus);
  let activeHabits = $derived(app.habits.filter((h) => !h.archived));
  let openTasks = $derived(app.tasks.filter((t) => !t.done));

  $effect(() => {
    if (app.focusPopoverOpen && focus) {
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

  function resolveTarget(): { kind: 'free' | 'task' | 'habit'; id: number | null; title: string } {
    if (selectedTargetKey.startsWith('habit:')) {
      const id = Number(selectedTargetKey.slice(6));
      const h = activeHabits.find((x) => x.id === id);
      if (h) return { kind: 'habit', id: h.id, title: h.name };
    } else if (selectedTargetKey.startsWith('task:')) {
      const id = Number(selectedTargetKey.slice(5));
      const t = openTasks.find((x) => x.id === id);
      if (t) return { kind: 'task', id: t.id, title: t.title };
    }
    return { kind: 'free', id: null, title: '自由专注' };
  }

  async function onTargetChange() {
    const target = resolveTarget();
    await app.setFocusTarget(target);
  }

  async function startMode(mode: 'countdown' | 'stopwatch' | 'break', mins: number) {
    const target = mode === 'break' ? { kind: 'free' as const, id: null, title: '短休' } : resolveTarget();
    await app.startFocus(mode, mins, target);
  }

  let progressPct = $derived.by(() => {
    if (!focus || focus.mode === 'stopwatch' || focus.total_secs <= 0) return 0;
    return Math.min(100, Math.round((focus.elapsed_secs / focus.total_secs) * 100));
  });

  let readout = $derived.by(() => {
    if (!focus) return '25:00';
    if (focus.phase === 'idle') return `${String(customMins).padStart(2, '0')}:00`;
    return focus.mode === 'stopwatch'
      ? formatDurationSecs(focus.elapsed_secs)
      : formatDurationSecs(focus.remaining_secs);
  });
</script>

{#if app.focusPopoverOpen && focus}
  <!-- Invisible click-outside catcher -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="fixed inset-0 z-40" onclick={() => (app.focusPopoverOpen = false)}></div>

  <div
    class="fixed inset-x-3 bottom-16 md:inset-x-auto md:bottom-14 z-50 md:w-[336px] surface-popover p-4 space-y-3.5 anim-pop safe-bottom {app.prefs?.sidebar_collapsed ? 'md:left-[70px]' : 'md:left-4'}"
  >
    <!-- Header -->
    <div class="flex items-center justify-between">
      <div class="flex items-center gap-2">
        <Timer class="w-4 h-4" style="color: var(--accent);" />
        <span class="text-[13.5px] font-semibold">专注计时器</span>
        {#if focus.phase === 'running'}
          <span class="text-[11px] px-1.5 py-0.5 rounded-full font-medium" style="background: var(--accent-soft); color: var(--accent);">
            进行中
          </span>
        {:else if focus.phase === 'paused'}
          <span class="text-[11px] px-1.5 py-0.5 rounded-full font-medium" style="background: var(--warning-soft); color: var(--warning);">
            已暂停
          </span>
        {:else if focus.phase === 'finished'}
          <span class="text-[11px] px-1.5 py-0.5 rounded-full font-medium" style="background: var(--success-soft); color: var(--success);">
            已完成
          </span>
        {/if}
      </div>
      <button class="btn-ghost w-6 h-6 flex items-center justify-center cursor-pointer" onclick={() => (app.focusPopoverOpen = false)}>
        <X class="w-3.5 h-3.5" />
      </button>
    </div>

    <!-- Target Picker -->
    <div class="space-y-1">
      <label class="flex items-center gap-1.5 text-[11.5px]" style="color: var(--text-muted);" for="focus-target-select">
        <Target class="w-3 h-3" />
        <span>专注目标（完成后自动累计时长）</span>
      </label>
      <select
        id="focus-target-select"
        bind:value={selectedTargetKey}
        onchange={onTargetChange}
        class="input-base w-full h-8.5 px-2.5 text-[12.5px] cursor-pointer"
      >
        <option value="free">自由专注（独立记账）</option>
        {#if activeHabits.length > 0}
          <optgroup label="习惯打卡">
            {#each activeHabits as h (h.id)}
              <option value="habit:{h.id}">习惯 · {h.name}</option>
            {/each}
          </optgroup>
        {/if}
        {#if openTasks.length > 0}
          <optgroup label="未完成任务">
            {#each openTasks.slice(0, 30) as t (t.id)}
              <option value="task:{t.id}">任务 · {t.title}</option>
            {/each}
          </optgroup>
        {/if}
      </select>
    </div>

    <!-- Timer Readout -->
    <div class="rounded-xl p-4 text-center space-y-2.5" style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);">
      <div class="font-mono-num text-[38px] leading-none font-semibold tracking-tight" style="color: var(--text-primary);">
        {readout}
      </div>
      <div class="text-[12px] truncate" style="color: var(--text-secondary);">
        {focus.phase === 'finished'
          ? `刚刚完成 ${focus.last_completed_mins} 分钟「${focus.target.title}」`
          : focus.target.title}
      </div>
      {#if focus.phase === 'running' || focus.phase === 'paused'}
        <div class="w-full h-1.5 rounded-full overflow-hidden" style="background: var(--border-subtle);">
          <div
            class="h-full rounded-full transition-[width] duration-300"
            style="width: {focus.mode === 'stopwatch' ? 100 : progressPct}%; background: {focus.phase === 'paused' ? 'var(--warning)' : 'var(--accent)'};"
          ></div>
        </div>
      {/if}
    </div>

    <!-- Action Controls -->
    {#if focus.phase === 'running' || focus.phase === 'paused'}
      <div class="grid grid-cols-3 gap-2">
        <button
          class="btn-primary h-9 text-[12.5px] flex items-center justify-center gap-1.5 cursor-pointer"
          onclick={() => (focus.phase === 'running' ? app.pauseFocus() : app.resumeFocus())}
        >
          {#if focus.phase === 'running'}
            <Pause class="w-3.5 h-3.5" /> 暂停
          {:else}
            <Play class="w-3.5 h-3.5" /> 继续
          {/if}
        </button>
        <button
          class="btn-outline h-9 text-[12.5px] flex items-center justify-center gap-1 cursor-pointer"
          title="提前结算已专注时长"
          onclick={() => app.completeFocusEarly()}
        >
          <Check class="w-3.5 h-3.5" /> 结算
        </button>
        <button
          class="btn-ghost h-9 text-[12.5px] flex items-center justify-center gap-1 cursor-pointer"
          style="color: var(--danger);"
          onclick={() => app.cancelFocus()}
        >
          <Square class="w-3 h-3" /> 放弃
        </button>
      </div>
    {:else if focus.phase === 'finished'}
      <div class="flex flex-col gap-2">
        <div class="grid grid-cols-2 gap-2">
          <button
            class="btn-primary h-9 text-[12.5px] flex items-center justify-center gap-1.5 cursor-pointer"
            onclick={() => startMode('break', 5)}
          >
            <Coffee class="w-3.5 h-3.5" /> 短休 5 分钟
          </button>
          <button
            class="btn-outline h-9 text-[12.5px] flex items-center justify-center gap-1.5 cursor-pointer"
            onclick={() => startMode('countdown', customMins)}
          >
            <Play class="w-3.5 h-3.5" /> 再来一轮
          </button>
        </div>
        {#if focus.target.kind === 'task' && focus.target.id != null}
          <button
            class="btn-ghost h-8 text-[12px] cursor-pointer"
            style="color: var(--success);"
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
      <!-- Preset pills + custom duration -->
      <div class="space-y-2.5">
        <div class="flex flex-wrap gap-1.5">
          {#each [15, 25, 45, 60] as m}
            <button
              type="button"
              class="h-7.5 px-2.5 rounded-lg text-[12px] font-mono-num transition-colors cursor-pointer"
              style="
                background: {customMins === m ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
                color: {customMins === m ? 'var(--accent)' : 'var(--text-secondary)'};
                border: 1px solid {customMins === m ? 'var(--accent-ring)' : 'var(--border-subtle)'};
              "
              onclick={() => (customMins = m)}
            >
              {m}m
            </button>
          {/each}
          <button
            type="button"
            class="h-7.5 px-2.5 rounded-lg text-[12px] transition-colors cursor-pointer"
            style="background: var(--bg-subtle); color: var(--text-secondary); border: 1px solid var(--border-subtle);"
            onclick={() => startMode('stopwatch', 25)}
          >
            正计时
          </button>
          <button
            type="button"
            class="h-7.5 px-2.5 rounded-lg text-[12px] transition-colors cursor-pointer"
            style="background: var(--bg-subtle); color: var(--text-secondary); border: 1px solid var(--border-subtle);"
            onclick={() => startMode('break', 5)}
          >
            短休 5m
          </button>
        </div>

        <div class="flex items-center gap-2">
          <div class="flex items-center gap-1.5 flex-1">
            <input
              type="number"
              min="1"
              max="180"
              bind:value={customMins}
              class="input-base w-18 h-9 px-2.5 text-[13px] font-mono-num text-center"
            />
            <span class="text-[12px]" style="color: var(--text-muted);">分钟</span>
          </div>
          <button
            class="btn-primary h-9 px-4 text-[13px] flex items-center gap-1.5 cursor-pointer"
            onclick={() => startMode('countdown', Math.max(1, Math.min(180, Number(customMins) || 25)))}
          >
            <Play class="w-3.5 h-3.5" /> 开始专注
          </button>
        </div>
      </div>
    {/if}
  </div>
{/if}
