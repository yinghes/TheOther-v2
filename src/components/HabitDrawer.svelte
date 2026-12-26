<script lang="ts">
  import { Archive, Coffee, RotateCcw, Trash2, X } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import {
    WEEKDAY_CN,
    formatFocusHours,
    habitBestStreak,
    habitIsSkipped,
    habitStreak,
    habitTotalFocus,
  } from '../lib/date';

  let name = $state('');
  let scheduleMode = $state<'flexible' | 'weekdays'>('flexible');
  let weekly = $state(0);
  let scheduleDays = $state<number[]>([1, 2, 3, 4, 5]);
  let dailyTarget = $state(1);
  let armedDelete = $state(false);
  let nameInputEl = $state<HTMLInputElement | null>(null);

  let drawer = $derived(app.habitDrawer);
  let editingHabit = $derived(
    drawer?.mode === 'edit' ? app.habits.find((h) => h.id === drawer.id) ?? null : null
  );
  const todayKey = $derived(app.todayKey);

  $effect(() => {
    const d = app.habitDrawer;
    armedDelete = false;
    if (!d) return;
    if (d.mode === 'new') {
      name = '';
      scheduleMode = 'flexible';
      weekly = 0;
      scheduleDays = [1, 3, 5];
      dailyTarget = 1;
      setTimeout(() => nameInputEl?.focus(), 20);
    } else {
      const h = app.habits.find((x) => x.id === d.id);
      if (!h) return;
      name = h.name;
      weekly = h.weekly;
      dailyTarget = Math.max(1, h.daily_target || 1);
      if (h.schedule_days && h.schedule_days.length > 0) {
        scheduleMode = 'weekdays';
        scheduleDays = [...h.schedule_days];
      } else {
        scheduleMode = 'flexible';
        scheduleDays = [1, 3, 5];
      }
    }
  });

  function toggleWeekday(day: number) {
    if (scheduleDays.includes(day)) {
      if (scheduleDays.length > 1) {
        scheduleDays = scheduleDays.filter((d) => d !== day);
      }
    } else {
      scheduleDays = [...scheduleDays, day].sort((a, b) => a - b);
    }
  }

  async function submit() {
    const clean = name.trim();
    if (!clean || !drawer) return;
    const input = {
      name: clean,
      weekly: scheduleMode === 'flexible' ? weekly : scheduleDays.length,
      daily_target: Math.max(1, Math.min(99, Number(dailyTarget) || 1)),
      schedule_days: scheduleMode === 'weekdays' ? scheduleDays : [],
    };
    if (drawer.mode === 'new') {
      await app.createHabit(input);
      app.showToast(`已创建习惯「${clean}」`, true);
    } else {
      await app.updateHabit(drawer.id, input);
      app.showToast('已更新习惯设置', true);
    }
    app.habitDrawer = null;
  }
</script>

{#if drawer}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-40 flex items-end md:items-stretch justify-end anim-fade"
    style="background: rgba(0, 0, 0, 0.48); backdrop-filter: blur(2px);"
    onclick={() => (app.habitDrawer = null)}
  >
    <div
      class="w-full md:max-w-[420px] h-[90dvh] md:h-full rounded-t-2xl md:rounded-none flex flex-col border-t md:border-t-0 md:border-l anim-sheet md:anim-drawer safe-bottom"
      style="background: var(--bg-elevated); border-color: var(--border-default); box-shadow: var(--shadow-lg);"
      onclick={(e) => e.stopPropagation()}
    >
      <div class="md:hidden w-10 h-1 rounded-full mx-auto mt-2.5 shrink-0" style="background: var(--border-strong);"></div>
      <!-- Top bar -->
      <div class="flex items-center justify-between px-5 h-13 border-b shrink-0" style="border-color: var(--border-subtle);">
        <span class="text-[13px] font-semibold">
          {drawer.mode === 'new' ? '新建习惯' : '习惯设置'}
        </span>
        <button type="button" class="btn-ghost w-7.5 h-7.5 flex items-center justify-center cursor-pointer" onclick={() => (app.habitDrawer = null)}>
          <X class="w-4 h-4" />
        </button>
      </div>

      <!-- Body -->
      <div class="flex-1 overflow-y-auto px-5 py-4 space-y-5">
        <div>
          <div class="text-[12px] mb-1.5 font-medium" style="color: var(--text-secondary);">习惯名称</div>
          <input
            bind:this={nameInputEl}
            bind:value={name}
            type="text"
            enterkeyhint="done"
            placeholder="例如：阅读 30 分钟、喝水 8 杯..."
            class="input-base w-full px-3 py-2.5 text-[15px] font-medium"
            onkeydown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
          />
        </div>

        <!-- Schedule Mode -->
        <div class="space-y-2.5">
          <div class="text-[12px] font-medium" style="color: var(--text-secondary);">打卡频率</div>
          <div class="grid grid-cols-2 gap-1.5 p-1 rounded-lg" style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);">
            <button
              type="button"
              class="h-8 px-2 rounded-md text-[12px] sm:text-[12.5px] font-medium whitespace-nowrap truncate cursor-pointer transition-colors"
              style="background: {scheduleMode === 'flexible' ? 'var(--bg-card)' : 'transparent'}; color: {scheduleMode === 'flexible' ? 'var(--text-primary)' : 'var(--text-muted)'};"
              onclick={() => (scheduleMode = 'flexible')}
            >
              每天 / 每周目标
            </button>
            <button
              type="button"
              class="h-8 px-2 rounded-md text-[12px] sm:text-[12.5px] font-medium whitespace-nowrap truncate cursor-pointer transition-colors"
              style="background: {scheduleMode === 'weekdays' ? 'var(--bg-card)' : 'transparent'}; color: {scheduleMode === 'weekdays' ? 'var(--text-primary)' : 'var(--text-muted)'};"
              onclick={() => (scheduleMode = 'weekdays')}
            >
              指定星期 · 休不断连
            </button>
          </div>

          {#if scheduleMode === 'flexible'}
            <div>
              <div class="text-[11.5px] mb-1.5" style="color: var(--text-muted);">每周目标天数（0 = 每天）</div>
              <div class="grid grid-cols-8 gap-1">
                {#each [0, 1, 2, 3, 4, 5, 6, 7] as n}
                  {const active = $derived(weekly === n)}
                  <button
                    type="button"
                    class="h-8 rounded-md text-[12px] font-mono-num cursor-pointer transition-colors"
                    style="
                      background: {active ? 'var(--accent)' : 'var(--bg-subtle)'};
                      color: {active ? 'var(--on-accent)' : 'var(--text-secondary)'};
                    "
                    onclick={() => (weekly = n)}
                  >
                    {n === 0 ? '不限' : n}
                  </button>
                {/each}
              </div>
            </div>
          {:else}
            <div>
              <div class="text-[11.5px] mb-1.5" style="color: var(--text-muted);">未勾选的日期视为固定休息日，不会中断连续天数</div>
              <div class="grid grid-cols-7 gap-1.5">
                {#each WEEKDAY_CN as wd, i}
                  {const dayNum = $derived(i + 1)}
                  {const active = $derived(scheduleDays.includes(dayNum))}
                  <button
                    type="button"
                    class="h-9 rounded-lg text-[12.5px] font-medium cursor-pointer transition-colors"
                    style="
                      background: {active ? 'var(--accent)' : 'var(--bg-subtle)'};
                      color: {active ? 'var(--on-accent)' : 'var(--text-secondary)'};
                    "
                    onclick={() => toggleWeekday(dayNum)}
                  >
                    周{wd}
                  </button>
                {/each}
              </div>
            </div>
          {/if}
        </div>

        <!-- Daily Count Target -->
        <div class="space-y-2">
          <div class="text-[12px] font-medium" style="color: var(--text-secondary);">每日目标次数</div>
          <div class="flex items-center gap-1.5 flex-wrap">
            {#each [1, 2, 3, 5, 8] as cnt}
              {const active = $derived(dailyTarget === cnt)}
              <button
                type="button"
                class="h-8 px-3 rounded-lg text-[12.5px] font-mono-num cursor-pointer transition-colors"
                style="
                  background: {active ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
                  color: {active ? 'var(--accent)' : 'var(--text-secondary)'};
                  border: 1px solid {active ? 'var(--accent-ring)' : 'var(--border-subtle)'};
                "
                onclick={() => (dailyTarget = cnt)}
              >
                {cnt === 1 ? '1次 (普通)' : `${cnt}次`}
              </button>
            {/each}
            <input
              type="number"
              min="1"
              max="99"
              bind:value={dailyTarget}
              class="input-base w-16 h-8 px-2 text-center font-mono-num text-[12.5px]"
            />
          </div>
          <div class="text-[11.5px]" style="color: var(--text-muted);">
            设为 2 次及以上时，打卡页会显示「− / +」计次步进按钮。
          </div>
        </div>

        <!-- Existing habit stats & lifecycle controls -->
        {#if editingHabit}
          <div class="rounded-xl p-3 sm:p-3.5 grid grid-cols-4 gap-1.5 sm:gap-2 text-center" style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);">
            <div>
              <div class="text-[11px]" style="color: var(--text-muted);">累计天数</div>
              <div class="text-[15px] sm:text-[17px] font-semibold font-mono-num mt-0.5">{editingHabit.marks.length}</div>
            </div>
            <div>
              <div class="text-[11px]" style="color: var(--text-muted);">当前连续</div>
              <div class="text-[15px] sm:text-[17px] font-semibold font-mono-num mt-0.5" style="color: var(--accent);">{habitStreak(editingHabit)}</div>
            </div>
            <div>
              <div class="text-[11px]" style="color: var(--text-muted);">历史最长</div>
              <div class="text-[15px] sm:text-[17px] font-semibold font-mono-num mt-0.5">{habitBestStreak(editingHabit)}</div>
            </div>
            <div>
              <div class="text-[11px]" style="color: var(--text-muted);">累计专注</div>
              <div class="text-[15px] sm:text-[17px] font-semibold font-mono-num mt-0.5">{formatFocusHours(habitTotalFocus(editingHabit))}</div>
            </div>
          </div>

          <div class="space-y-2 pt-2 border-t" style="border-color: var(--border-subtle);">
            {#if !editingHabit.archived}
              {const skipped = $derived(habitIsSkipped(editingHabit, todayKey))}
              <button
                type="button"
                class="w-full btn-outline h-9 px-3 text-[12.5px] flex items-center justify-between cursor-pointer"
                onclick={() => app.toggleHabitSkip(editingHabit.id, todayKey)}
              >
                <span class="flex items-center gap-2">
                  <Coffee class="w-3.5 h-3.5" />
                  <span>{skipped ? '取消今日休息日标记' : '今日请假 / 休息（保留连续记录）'}</span>
                </span>
                {#if skipped}
                  <span class="text-[11px] px-1.5 py-0.5 rounded" style="background: var(--warning-soft); color: var(--warning);">休息中</span>
                {/if}
              </button>

              <button
                type="button"
                class="w-full btn-outline h-9 px-3 text-[12.5px] flex items-center gap-2 cursor-pointer"
                onclick={() => app.archiveHabit(editingHabit.id)}
              >
                <Archive class="w-3.5 h-3.5" />
                <span>结束打卡（退出今日清单，历史记录完整保留）</span>
              </button>
            {:else}
              <button
                type="button"
                class="w-full btn-outline h-9 px-3 text-[12.5px] flex items-center gap-2 cursor-pointer"
                style="color: var(--success);"
                onclick={() => {
                  app.resumeHabit(editingHabit.id);
                  app.habitDrawer = null;
                }}
              >
                <RotateCcw class="w-3.5 h-3.5" />
                <span>恢复到今日打卡</span>
              </button>
            {/if}

            <button
              type="button"
              class="w-full h-9 px-3 rounded-lg text-[12.5px] flex items-center gap-2 cursor-pointer transition-colors"
              style="
                background: {armedDelete ? 'var(--danger)' : 'var(--danger-soft)'};
                color: {armedDelete ? '#fff' : 'var(--danger)'};
              "
              onclick={() => {
                if (!armedDelete) {
                  armedDelete = true;
                  return;
                }
                app.deleteHabit(editingHabit.id);
              }}
            >
              <Trash2 class="w-3.5 h-3.5" />
              <span>
                {armedDelete
                  ? app.isMobile
                    ? '再次点击确认彻底删除（删除后可撤销）'
                    : '再次点击确认彻底删除（支持 Ctrl+Z 撤销）'
                  : '删除习惯及历史记录'}
              </span>
            </button>
          </div>
        {/if}
      </div>

      <!-- Footer -->
      <div class="flex items-center justify-end gap-2 px-5 py-3 border-t shrink-0" style="border-color: var(--border-subtle); background: var(--bg-subtle);">
        <button type="button" class="btn-outline h-8.5 px-3.5 text-[13px] cursor-pointer" onclick={() => (app.habitDrawer = null)}>
          取消
        </button>
        <button
          type="button"
          class="btn-primary h-8.5 px-4 text-[13px] cursor-pointer"
          disabled={!name.trim()}
          onclick={submit}
        >
          {drawer.mode === 'new' ? '创建习惯' : '保存修改'}
        </button>
      </div>
    </div>
  </div>
{/if}
