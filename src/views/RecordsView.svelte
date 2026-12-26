<script lang="ts">
  import { ChevronLeft, ChevronRight, Clock, Flame, Plus, RotateCcw, Trophy, X } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import {
    WEEKDAY_CN,
    addDays,
    formatFocusHours,
    habitBestStreak,
    habitCoverage,
    habitTotalFocus,
    isoWeekday,
    parseDateStr,
    todayDate,
    toDateStr,
  } from '../lib/date';
  import type { Habit } from '../lib/types';

  const today = $derived(app.todayDate);
  const todayKey = $derived(app.todayKey);

  let selectedYear = $state(todayDate().getFullYear());
  let filterHabitId = $state<number | null>(null);
  let hoverCell = $state<{
    key: string;
    x: number;
    y: number;
    count: number;
    details: Array<{ name: string; note?: string; focus?: number }>;
  } | null>(null);
  let selectedCell = $state<{
    key: string;
    count: number;
    details: Array<{ name: string; note?: string; focus?: number }>;
  } | null>(null);
  let heatmapScrollEl = $state<HTMLDivElement | null>(null);

  $effect(() => {
    if (heatmapScrollEl && selectedYear === today.getFullYear()) {
      heatmapScrollEl.scrollLeft = heatmapScrollEl.scrollWidth;
    }
  });

  let allHabits = $derived(app.habits);
  let activeCount = $derived(allHabits.filter((h) => !h.archived).length);

  // Aggregate distinct days across all habits (including archived!)
  let distinctDays = $derived.by(() => {
    const s = new Set<string>();
    for (const h of allHabits) {
      for (const m of h.marks) s.add(m);
    }
    return s.size;
  });

  let totalMarks = $derived(allHabits.reduce((sum, h) => sum + h.marks.length, 0));
  let maxBestStreak = $derived(allHabits.reduce((mx, h) => Math.max(mx, habitBestStreak(h)), 0));

  let totalFocusMins = $derived.by(() => {
    const archived = app.data?.archived_focus_mins ?? 0;
    const sessions = app.data?.focus_sessions ?? [];
    if (sessions.length > 0 || archived > 0) {
      return archived + sessions.reduce((s, x) => s + (x.duration_mins || 0), 0);
    }
    const habitMins = allHabits.reduce((s, h) => s + habitTotalFocus(h), 0);
    const taskMins = app.tasks.reduce((s, t) => s + (t.focus_mins || 0), 0);
    return habitMins + taskMins;
  });

  // Available years in records
  let yearsAvailable = $derived.by(() => {
    const yrs = new Set<number>([today.getFullYear()]);
    for (const h of allHabits) {
      for (const m of h.marks) {
        const y = Number(m.slice(0, 4));
        if (y >= 2000 && y <= 2100) yrs.add(y);
      }
    }
    return Array.from(yrs).sort((a, b) => a - b);
  });

  // Heatmap map: dateKey -> list of hit details
  let dayMap = $derived.by(() => {
    const map = new Map<string, Array<{ name: string; note?: string; focus?: number }>>();
    const source = filterHabitId != null ? allHabits.filter((h) => h.id === filterHabitId) : allHabits;
    for (const h of source) {
      for (const m of h.marks) {
        const list = map.get(m) ?? [];
        list.push({
          name: h.name,
          note: h.notes?.[m],
          focus: h.focus_mins?.[m],
        });
        map.set(m, list);
      }
    }
    return map;
  });

  // 53-week Mon-Sun grid for selectedYear
  let heatColumns = $derived.by(() => {
    const jan1 = new Date(selectedYear, 0, 1);
    const dec31 = new Date(selectedYear, 11, 31);
    const startPad = isoWeekday(jan1) - 1;
    const gridStart = addDays(jan1, -startPad);

    const cols: Array<{
      monthLabel: string;
      days: Array<{ key: string; inYear: boolean; isFuture: boolean; count: number }>;
    }> = [];

    let cur = gridStart;
    let lastMonth = -1;
    while (cur <= dec31) {
      const days: Array<{ key: string; inYear: boolean; isFuture: boolean; count: number }> = [];
      let label = '';
      for (let r = 0; r < 7; r++) {
        const d = addDays(cur, r);
        const key = toDateStr(d);
        const inYear = d.getFullYear() === selectedYear;
        if (inYear && d.getDate() <= 7 && d.getMonth() !== lastMonth && r === 0) {
          label = `${d.getMonth() + 1}月`;
          lastMonth = d.getMonth();
        }
        days.push({
          key,
          inYear,
          isFuture: key > todayKey,
          count: dayMap.get(key)?.length ?? 0,
        });
      }
      cols.push({ monthLabel: label, days });
      cur = addDays(cur, 7);
    }
    return cols;
  });

  function heatColor(count: number): string {
    if (count <= 0) return 'var(--heat-0)';
    if (filterHabitId != null) return 'var(--heat-4)';
    if (count === 1) return 'var(--heat-1)';
    if (count === 2) return 'var(--heat-2)';
    if (count === 3) return 'var(--heat-3)';
    return 'var(--heat-4)';
  }

  let ledgerRows = $derived.by(() => {
    const active = allHabits.filter((h) => !h.archived).sort((a, b) => a.order - b.order);
    const ended = allHabits.filter((h) => h.archived).sort((a, b) => (b.ended ?? '').localeCompare(a.ended ?? ''));
    return [...active, ...ended];
  });

  function firstMark(h: Habit): string {
    if (!h.marks.length) return '—';
    return [...h.marks].sort()[0].slice(5).replace('-', '.');
  }

  function lastMark(h: Habit): string {
    if (!h.marks.length) return '—';
    const last = [...h.marks].sort().at(-1)!;
    if (last === todayKey) return '今天';
    const d = parseDateStr(last);
    if (!d) return last;
    return `${d.getMonth() + 1}.${d.getDate()}`;
  }

  let recentSessions = $derived(
    [...(app.data?.focus_sessions ?? [])].sort((a, b) => b.ended_at - a.ended_at).slice(0, 12)
  );

  function fmtTime(ms: number): string {
    const d = new Date(ms);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
</script>

<div class="h-full overflow-y-auto">
  <div class="max-w-[960px] mx-auto px-4 py-4 md:px-6 md:py-6 space-y-5 md:space-y-6">
    <!-- Header (consistent across views — includes New Habit CTA!) -->
    <header class="flex items-start sm:items-center justify-between gap-3">
      <div class="min-w-0 flex-1">
        <h1 class="text-[20px] md:text-[22px] font-semibold tracking-tight">记录</h1>
        <p class="text-[12px] md:text-[12.5px] mt-0.5 leading-snug" style="color: var(--text-muted);">
          所有历史打卡与专注账本（含已结束习惯）
        </p>
      </div>
      <button
        type="button"
        class="btn-primary h-8.5 px-3 md:px-3.5 text-[12.5px] md:text-[13px] flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
        onclick={() => (app.habitDrawer = { mode: 'new' })}
      >
        <Plus class="w-4 h-4 shrink-0" /> 新建习惯
      </button>
    </header>

    <!-- 4 Crisp KPI Cards -->
    <section class="grid grid-cols-2 md:grid-cols-4 gap-3">
      <div class="surface-card p-3.5 md:p-4">
        <div class="text-[12px]" style="color: var(--text-muted);">累计打卡天数</div>
        <div class="text-[24px] md:text-[28px] font-semibold font-mono-num tracking-tight mt-1">{distinctDays}</div>
        <div class="text-[11.5px] mt-1 truncate" style="color: var(--text-muted);">进行中 {activeCount} / 共 {allHabits.length} 项</div>
      </div>

      <div class="surface-card p-3.5 md:p-4">
        <div class="text-[12px]" style="color: var(--text-muted);">总打卡次数</div>
        <div class="text-[24px] md:text-[28px] font-semibold font-mono-num tracking-tight mt-1">{totalMarks}</div>
        <div class="text-[11.5px] mt-1 truncate" style="color: var(--text-muted);">每次达标均记入账本</div>
      </div>

      <div class="surface-card p-3.5 md:p-4">
        <div class="flex items-center gap-1.5 text-[12px]" style="color: var(--text-muted);">
          <Flame class="w-3.5 h-3.5 shrink-0" style="color: var(--warning);" /> 最长连续
        </div>
        <div class="text-[24px] md:text-[28px] font-semibold font-mono-num tracking-tight mt-1" style="color: var(--accent);">
          {maxBestStreak}<span class="text-[13px] font-normal ml-1" style="color: var(--text-muted);">天</span>
        </div>
        <div class="text-[11.5px] mt-1 truncate" style="color: var(--text-muted);">跨习惯历史峰值</div>
      </div>

      <div class="surface-card p-3.5 md:p-4">
        <div class="flex items-center gap-1.5 text-[12px]" style="color: var(--text-muted);">
          <Clock class="w-3.5 h-3.5 shrink-0" style="color: var(--success);" /> 累计专注时长
        </div>
        <div class="text-[24px] md:text-[28px] font-semibold font-mono-num tracking-tight mt-1">
          {formatFocusHours(totalFocusMins)}
        </div>
        <div class="text-[11.5px] mt-1 truncate" style="color: var(--text-muted);">习惯 + 任务 + 自由专注</div>
      </div>
    </section>

    <!-- Full-Year Heatmap -->
    <section class="surface-card p-4 md:p-5 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <span class="text-[14px] font-semibold font-mono-num">{selectedYear} 年热力图</span>
          {#if yearsAvailable.length > 1}
            <div class="flex items-center gap-0.5">
              <button
                type="button"
                class="btn-ghost w-6.5 h-6.5 flex items-center justify-center cursor-pointer"
                onclick={() => (selectedYear -= 1)}
              >
                <ChevronLeft class="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                class="btn-ghost w-6.5 h-6.5 flex items-center justify-center cursor-pointer"
                disabled={selectedYear >= today.getFullYear()}
                onclick={() => (selectedYear += 1)}
              >
                <ChevronRight class="w-3.5 h-3.5" />
              </button>
            </div>
          {/if}
        </div>

        <!-- Habit Filter Chips -->
        <div class="flex items-center flex-wrap gap-1.5">
          <button
            type="button"
            class="h-6.5 px-2.5 rounded-md text-[12px] cursor-pointer transition-colors"
            style="
              background: {filterHabitId === null ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
              color: {filterHabitId === null ? 'var(--accent)' : 'var(--text-secondary)'};
            "
            onclick={() => (filterHabitId = null)}
          >
            全部习惯
          </button>
          {#each allHabits as h (h.id)}
            <button
              type="button"
              class="h-6.5 px-2.5 rounded-md text-[12px] cursor-pointer transition-colors max-w-[140px] truncate"
              style="
                background: {filterHabitId === h.id ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
                color: {filterHabitId === h.id ? 'var(--accent)' : 'var(--text-secondary)'};
              "
              onclick={() => (filterHabitId = filterHabitId === h.id ? null : h.id)}
            >
              {h.name}
            </button>
          {/each}
        </div>
      </div>

      <!-- Heatmap Grid -->
      <div bind:this={heatmapScrollEl} class="overflow-x-auto pb-1">
        <div class="inline-flex gap-1.5">
          <!-- Weekday labels -->
          <div class="flex flex-col justify-between pt-5 pb-0.5 text-[10px] w-4 shrink-0" style="color: var(--text-muted);">
            <span>{WEEKDAY_CN[0]}</span>
            <span>{WEEKDAY_CN[2]}</span>
            <span>{WEEKDAY_CN[4]}</span>
            <span>{WEEKDAY_CN[6]}</span>
          </div>

          <div class="flex gap-[3px]">
            {#each heatColumns as col}
              <div class="flex flex-col gap-[3px]">
                <div class="h-4 text-[10px] whitespace-nowrap" style="color: var(--text-muted);">
                  {col.monthLabel}
                </div>
                {#each col.days as cell}
                  {#if !cell.inYear || cell.isFuture}
                    <div class="w-[12px] h-[12px] rounded-[2.5px] opacity-0"></div>
                  {:else}
                    <!-- svelte-ignore a11y_click_events_have_key_events -->
                    <!-- svelte-ignore a11y_no_static_element_interactions -->
                    <div
                      class="w-[12px] h-[12px] rounded-[2.5px] transition-transform hover:scale-125 cursor-pointer"
                      style="
                        background: {heatColor(cell.count)};
                        outline: {selectedCell?.key === cell.key ? '1.5px solid var(--text-primary)' : 'none'};
                      "
                      onclick={() => {
                        if (selectedCell?.key === cell.key) {
                          selectedCell = null;
                        } else {
                          selectedCell = {
                            key: cell.key,
                            count: cell.count,
                            details: dayMap.get(cell.key) ?? [],
                          };
                        }
                      }}
                      onmouseenter={(e) => {
                        if (app.isMobile) return;
                        hoverCell = {
                          key: cell.key,
                          x: e.clientX,
                          y: e.clientY,
                          count: cell.count,
                          details: dayMap.get(cell.key) ?? [],
                        };
                      }}
                      onmousemove={(e) => {
                        if (app.isMobile) return;
                        if (hoverCell) hoverCell = { ...hoverCell, x: e.clientX, y: e.clientY };
                      }}
                      onmouseleave={() => (hoverCell = null)}
                    ></div>
                  {/if}
                {/each}
              </div>
            {/each}
          </div>
        </div>
      </div>

      <!-- Mobile / Click Selected Cell Detail Strip -->
      {#if selectedCell}
        <div class="rounded-lg px-3 py-2 text-[12px] flex items-start justify-between gap-2 anim-fade" style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);">
          <div class="space-y-0.5 min-w-0">
            <div class="flex items-center gap-2">
              <span class="font-mono-num font-semibold">{selectedCell.key}</span>
              <span style="color: {selectedCell.details.length > 0 ? 'var(--accent)' : 'var(--text-muted)'};">
                {selectedCell.details.length > 0 ? `完成 ${selectedCell.details.length} 项习惯` : '无打卡记录'}
              </span>
            </div>
            {#each selectedCell.details as d}
              <div class="text-[11.5px]" style="color: var(--text-secondary);">
                · {d.name}{#if d.focus} ({d.focus}m){/if}{#if d.note} 「{d.note}」{/if}
              </div>
            {/each}
          </div>
          <button type="button" class="btn-ghost w-6 h-6 flex items-center justify-center shrink-0 cursor-pointer" onclick={() => (selectedCell = null)}>
            <X class="w-3.5 h-3.5" />
          </button>
        </div>
      {/if}

      <!-- Legend -->
      <div class="flex items-center justify-between gap-2 text-[11px]" style="color: var(--text-muted);">
        <span class="md:hidden">左右滑动查看 · 点击格子看详情</span>
        <span class="hidden md:inline"></span>
        <div class="flex items-center gap-1.5 shrink-0">
          <span>少</span>
          {#each ['var(--heat-0)', 'var(--heat-1)', 'var(--heat-2)', 'var(--heat-3)', 'var(--heat-4)'] as bg}
            <span class="w-3 h-3 rounded-[2.5px]" style="background: {bg};"></span>
          {/each}
          <span>多</span>
        </div>
      </div>
    </section>

    <!-- Aligned Full-Width Habit Ledger Table (Desktop) + Structured Cards (Mobile) -->
    <section class="surface-card overflow-hidden">
      <div class="px-4 md:px-5 py-3.5 border-b flex flex-wrap items-center justify-between gap-1.5" style="border-color: var(--border-subtle);">
        <span class="text-[14px] font-semibold">习惯台账</span>
        <span class="text-[11.5px] md:text-[12px]" style="color: var(--text-muted);">覆盖率 = 打卡天数 ÷ 首末跨度</span>
      </div>

      {#if ledgerRows.length === 0}
        <div class="p-8 text-center text-[13px]" style="color: var(--text-muted);">暂无习惯记录</div>
      {:else}
        <!-- Mobile Card Ledger (Zero awkward horizontal table scrolling!) -->
        <div class="md:hidden divide-y" style="border-color: var(--border-subtle);">
          {#each ledgerRows as h (h.id)}
            {const cov = $derived(Math.round(habitCoverage(h) * 100))}
            {const best = $derived(habitBestStreak(h))}
            {const fmins = $derived(habitTotalFocus(h))}
            <div class="p-4 space-y-2.5" style="opacity: {h.archived ? 0.72 : 1};">
              <div class="flex items-center justify-between gap-2">
                <button
                  type="button"
                  class="text-[14px] font-medium text-left truncate min-w-0 cursor-pointer"
                  onclick={() => (app.habitDrawer = { mode: 'edit', id: h.id })}
                >
                  {h.name}
                </button>
                {#if h.archived}
                  <button
                    type="button"
                    class="btn-outline h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1 shrink-0 whitespace-nowrap cursor-pointer"
                    onclick={() => app.resumeHabit(h.id)}
                  >
                    <RotateCcw class="w-3 h-3" /> 恢复
                  </button>
                {:else}
                  <span class="text-[11px] px-2 py-0.5 rounded-md shrink-0 whitespace-nowrap" style="background: var(--success-soft); color: var(--success);">
                    进行中
                  </span>
                {/if}
              </div>

              <div class="flex items-center gap-2.5">
                <div class="flex-1 h-1.5 rounded-full overflow-hidden" style="background: var(--bg-active);">
                  <div
                    class="h-full rounded-full"
                    style="width: {cov}%; background: {cov >= 80 ? 'var(--success)' : 'var(--accent)'};"
                  ></div>
                </div>
                <span class="font-mono-num text-[12px] shrink-0" style="color: {cov >= 80 ? 'var(--success)' : 'var(--text-secondary)'};">
                  覆盖率 {cov}%
                </span>
              </div>

              <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] font-mono-num" style="color: var(--text-muted);">
                <span>累计 {h.marks.length} 天</span>
                <span>最长 {best} 天</span>
                {#if fmins > 0}
                  <span style="color: var(--accent);">专注 {formatFocusHours(fmins)}</span>
                {/if}
                {#if h.marks.length > 0}
                  <span>最近 {lastMark(h)}</span>
                  <span>起止 {firstMark(h)}–{h.ended ? h.ended.slice(5).replace('-', '.') : '今'}</span>
                {:else}
                  <span>尚未打卡</span>
                {/if}
              </div>
            </div>
          {/each}
        </div>

        <!-- Desktop Table Ledger -->
        <div class="hidden md:block overflow-x-auto">
          <table class="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr class="border-b text-[11.5px] whitespace-nowrap" style="border-color: var(--border-subtle); color: var(--text-muted); background: var(--bg-subtle);">
                <th class="py-2.5 pl-5 pr-3 font-medium">习惯</th>
                <th class="py-2.5 px-3 font-medium">起止</th>
                <th class="py-2.5 px-3 font-medium text-right">天数</th>
                <th class="py-2.5 px-3 font-medium text-right">最长</th>
                <th class="py-2.5 px-3 font-medium">覆盖率</th>
                <th class="py-2.5 px-3 font-medium text-right">专注</th>
                <th class="py-2.5 px-3 font-medium text-right">最近</th>
                <th class="py-2.5 pl-3 pr-5 font-medium text-right">状态</th>
              </tr>
            </thead>
            <tbody>
              {#each ledgerRows as h (h.id)}
                {const cov = $derived(Math.round(habitCoverage(h) * 100))}
                {const best = $derived(habitBestStreak(h))}
                {const fmins = $derived(habitTotalFocus(h))}
                <tr
                  class="border-b last:border-b-0 transition-colors hover:bg-white/[0.02] whitespace-nowrap"
                  style="border-color: var(--border-subtle); opacity: {h.archived ? 0.7 : 1};"
                >
                  <td class="py-3 pl-5 pr-3 font-medium">
                    <button
                      type="button"
                      class="hover:underline text-left cursor-pointer"
                      onclick={() => (app.habitDrawer = { mode: 'edit', id: h.id })}
                    >
                      {h.name}
                    </button>
                  </td>
                  <td class="py-3 px-3 font-mono-num text-[12px]" style="color: var(--text-muted);">
                    {firstMark(h)} – {h.ended ? h.ended.slice(5).replace('-', '.') : '今'}
                  </td>
                  <td class="py-3 px-3 font-mono-num text-right">{h.marks.length}</td>
                  <td class="py-3 px-3 font-mono-num text-right">{best}</td>
                  <td class="py-3 px-3">
                    <div class="flex items-center gap-2">
                      <div class="w-16 h-1.5 rounded-full overflow-hidden" style="background: var(--bg-active);">
                        <div
                          class="h-full rounded-full"
                          style="width: {cov}%; background: {cov >= 80 ? 'var(--success)' : 'var(--accent)'};"
                        ></div>
                      </div>
                      <span class="font-mono-num text-[12px] w-9" style="color: {cov >= 80 ? 'var(--success)' : 'var(--text-secondary)'};">
                        {cov}%
                      </span>
                    </div>
                  </td>
                  <td class="py-3 px-3 font-mono-num text-right text-[12px]" style="color: var(--text-secondary);">
                    {fmins > 0 ? formatFocusHours(fmins) : '—'}
                  </td>
                  <td class="py-3 px-3 font-mono-num text-right text-[12px]" style="color: var(--text-secondary);">
                    {lastMark(h)}
                  </td>
                  <td class="py-3 pl-3 pr-5 text-right">
                    {#if h.archived}
                      <button
                        type="button"
                        class="btn-outline h-6.5 px-2 text-[11.5px] inline-flex items-center gap-1 cursor-pointer"
                        onclick={() => app.resumeHabit(h.id)}
                      >
                        <RotateCcw class="w-3 h-3" /> 恢复
                      </button>
                    {:else}
                      <span class="text-[11.5px] px-2 py-0.5 rounded-md" style="background: var(--success-soft); color: var(--success);">
                        进行中
                      </span>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </section>

    <!-- Focus Session History (Habits + Tasks + Free!) -->
    {#if recentSessions.length > 0}
      <section class="surface-card overflow-hidden">
        <div class="px-4 md:px-5 py-3.5 border-b flex items-center justify-between" style="border-color: var(--border-subtle);">
          <span class="text-[14px] font-semibold flex items-center gap-2">
            <Trophy class="w-4 h-4" style="color: var(--accent);" /> 最近专注记录
          </span>
          <span class="text-[12px]" style="color: var(--text-muted);">共 {app.data?.focus_sessions.length ?? 0} 次</span>
        </div>
        <div class="divide-y" style="border-color: var(--border-subtle);">
          {#each recentSessions as sess (sess.id)}
            <div class="px-4 md:px-5 py-2.5 flex items-center justify-between gap-3 text-[13px]">
              <div class="flex items-center gap-2.5 min-w-0">
                <span
                  class="text-[11px] px-1.5 py-0.5 rounded shrink-0"
                  style="
                    background: {sess.target_kind === 'habit' ? 'var(--success-soft)' : sess.target_kind === 'task' ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
                    color: {sess.target_kind === 'habit' ? 'var(--success)' : sess.target_kind === 'task' ? 'var(--accent)' : 'var(--text-secondary)'};
                  "
                >
                  {sess.target_kind === 'habit' ? '习惯' : sess.target_kind === 'task' ? '任务' : '自由'}
                </span>
                <span class="truncate">{sess.target_title}</span>
              </div>
              <div class="flex items-center gap-3 shrink-0 font-mono-num text-[12px]">
                <span style="color: var(--accent);">{sess.duration_mins} 分钟</span>
                <span style="color: var(--text-muted);">{fmtTime(sess.ended_at)}</span>
              </div>
            </div>
          {/each}
        </div>
      </section>
    {/if}
  </div>
</div>

<!-- Floating Heatmap Tooltip -->
{#if hoverCell}
  <div
    class="fixed z-50 pointer-events-none surface-popover px-3 py-2 text-[12px] max-w-[240px] space-y-1"
    style="left: {Math.min(hoverCell.x + 14, window.innerWidth - 260)}px; top: {Math.max(12, hoverCell.y - 12)}px;"
  >
    <div class="font-mono-num font-semibold">{hoverCell.key}</div>
    {#if hoverCell.details.length === 0}
      <div style="color: var(--text-muted);">无打卡记录</div>
    {:else}
      <div style="color: var(--accent);">完成 {hoverCell.details.length} 项习惯</div>
      {#each hoverCell.details as d}
        <div class="text-[11.5px]" style="color: var(--text-secondary);">
          · {d.name}{#if d.focus} ({d.focus}m){/if}
          {#if d.note}<div class="pl-2 opacity-80">「{d.note}」</div>{/if}
        </div>
      {/each}
    {/if}
  </div>
{/if}
