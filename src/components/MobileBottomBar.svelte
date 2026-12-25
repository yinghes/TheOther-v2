<script lang="ts">
  import { Calendar, CheckCircle2, Columns3, ListTodo, TrendingUp } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import { habitHit, habitIsScheduled, todayDate, toDateStr } from '../lib/date';
  import type { PageId } from '../lib/types';

  const today = $derived(todayDate());
  const todayKey = $derived(toDateStr(today));

  let pendingHabitsCount = $derived(
    app.habits.filter((h) => !h.archived && habitIsScheduled(h, today) && !habitHit(h, todayKey)).length
  );

  const tabs: Array<{ id: PageId; label: string; icon: typeof CheckCircle2 }> = [
    { id: 'checkin', label: '打卡', icon: CheckCircle2 },
    { id: 'records', label: '记录', icon: TrendingUp },
    { id: 'list', label: '清单', icon: ListTodo },
    { id: 'board', label: '看板', icon: Columns3 },
    { id: 'calendar', label: '日历', icon: Calendar },
  ];
</script>

<nav
  class="md:hidden shrink-0 border-t safe-bottom"
  style="background: var(--bg-sidebar); border-color: var(--border-subtle);"
  aria-label="主导航"
>
  <div class="grid grid-cols-5 h-14 px-1">
    {#each tabs as tab (tab.id)}
      {@const Icon = tab.icon}
      {@const active = app.page === tab.id}
      <button
        type="button"
        class="relative flex flex-col items-center justify-center gap-0.5 cursor-pointer transition-colors"
        style="color: {active ? 'var(--accent)' : 'var(--text-muted)'};"
        onclick={() => app.setPage(tab.id)}
      >
        <div class="relative">
          <Icon class="w-[20px] h-[20px]" strokeWidth={active ? 2.2 : 1.75} />
          {#if tab.id === 'checkin' && pendingHabitsCount > 0}
            <span
              class="absolute -top-1 -right-2 min-w-[14px] h-[14px] px-1 rounded-full text-[9px] font-mono-num font-semibold flex items-center justify-center"
              style="background: var(--accent); color: var(--on-accent);"
            >
              {pendingHabitsCount}
            </span>
          {/if}
        </div>
        <span class="text-[10.5px]" style="font-weight: {active ? 600 : 450};">{tab.label}</span>
      </button>
    {/each}
  </div>
</nav>
