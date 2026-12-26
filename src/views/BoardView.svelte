<script lang="ts">
  import { Calendar, Check, CheckSquare, MoreHorizontal, Plus, Repeat, Search, Timer, X } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import {
    addDays,
    humanTaskSpan,
    repeatLabel,
    taskPriority,
    taskStage,
    taskTags,
    toDateStr,
    type TaskStage,
  } from '../lib/date';
  import { matchQuery } from '../lib/search';
  import type { Task } from '../lib/types';

  const today = $derived(app.todayDate);

  const columns: Array<{ id: TaskStage; label: string; color: string; canAdd: boolean }> = [
    { id: 'overdue', label: '逾期', color: 'var(--danger)', canAdd: false },
    { id: 'today', label: '今天', color: 'var(--accent)', canAdd: true },
    { id: 'later', label: '之后', color: 'var(--warning)', canAdd: true },
    { id: 'unscheduled', label: '待安排', color: 'var(--text-muted)', canAdd: true },
  ];

  let dragTask = $state<{ id: number; fromStage: TaskStage } | null>(null);
  let dragOverStage = $state<TaskStage | null>(null);
  let addingStage = $state<TaskStage | null>(null);
  let inlineTitle = $state('');
  let mobileStage = $state<TaskStage>('today');

  let openTasks = $derived.by(() => {
    const q = app.searchQuery.trim();
    return app.tasks
      .filter((t) => {
        if (t.done) return false;
        if (app.selectedProjectId === 'inbox' && t.project_id) return false;
        if (app.selectedProjectId && app.selectedProjectId !== 'inbox' && t.project_id !== app.selectedProjectId) {
          return false;
        }
        if (app.tagFilter && !taskTags(t).includes(app.tagFilter)) return false;
        if (q && matchQuery(q, t.title, t.notes, taskTags(t).join(' ')) <= 0) return false;
        return true;
      })
      .sort((a, b) => a.order - b.order);
  });

  function tasksIn(stage: TaskStage): Task[] {
    return openTasks.filter((t) => taskStage(t, today) === stage);
  }

  function projectOf(t: Task) {
    if (!t.project_id) return null;
    return app.projects.find((p) => p.id === t.project_id) ?? null;
  }

  async function onDropColumn(targetStage: TaskStage) {
    const d = dragTask;
    dragTask = null;
    dragOverStage = null;
    if (!d) return;
    // CRITICAL BUG FIX from v1: never overwrite date when dropped onto the SAME column!
    if (d.fromStage === targetStage || targetStage === 'overdue') return;
    await app.restageTask(d.id, targetStage);
  }

  async function submitInline(stage: TaskStage) {
    const title = inlineTitle.trim();
    if (!title) {
      addingStage = null;
      return;
    }
    const due =
      stage === 'today'
        ? toDateStr(today)
        : stage === 'later'
          ? toDateStr(addDays(today, 2))
          : null;
    await app.createTask({
      title,
      due,
      project_id:
        app.selectedProjectId && app.selectedProjectId !== 'inbox'
          ? app.selectedProjectId
          : null,
    });
    inlineTitle = '';
    addingStage = null;
  }

  function openCardMenu(e: MouseEvent, t: Task) {
    app.openContextMenu(
      e,
      [
        { label: '标记已完成', onClick: () => app.toggleTask(t.id) },
        { label: '编辑详情', onClick: () => (app.taskDrawer = { mode: 'edit', id: t.id }) },
        {
          label: '开始专注',
          onClick: async () => {
            await app.startFocus('countdown', app.prefs?.focus_default_mins ?? 25, {
              kind: 'task',
              id: t.id,
              title: t.title,
            });
            app.focusPopoverOpen = true;
          },
        },
        { label: '', divider: true },
        { label: '移至今天', onClick: () => app.restageTask(t.id, 'today') },
        { label: '移至之后', onClick: () => app.restageTask(t.id, 'later') },
        { label: '移至待安排', onClick: () => app.restageTask(t.id, 'unscheduled') },
        { label: '', divider: true },
        { label: '删除任务', danger: true, onClick: () => app.deleteTask(t.id) },
      ],
      t.title
    );
  }
</script>

<div class="h-full flex flex-col overflow-hidden">
  <!-- Header -->
  <header class="px-4 md:px-6 pt-4 md:pt-5 pb-3 flex items-center justify-between gap-3 shrink-0">
    <div class="flex items-center gap-3 min-w-0">
      <h1 class="text-[20px] md:text-[22px] font-semibold tracking-tight">看板</h1>
      <span class="hidden md:inline text-[12.5px]" style="color: var(--text-muted);">拖动卡片跨栏即可调整时间阶段（支持撤销）</span>
    </div>

    <div class="flex items-center gap-2">
      <div class="hidden sm:block relative w-44 md:w-48">
        <Search class="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style="color: var(--text-muted);" />
        <input
          type="text"
          bind:value={app.searchQuery}
          placeholder="筛选看板卡片..."
          class="input-base w-full h-8.5 pl-8 pr-7 text-[12.5px]"
        />
        {#if app.searchQuery}
          <button type="button" class="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer" style="color: var(--text-muted);" onclick={() => (app.searchQuery = '')}>
            <X class="w-3.5 h-3.5" />
          </button>
        {/if}
      </div>
      <button
        type="button"
        class="btn-primary h-8.5 px-3 md:px-3.5 text-[12.5px] md:text-[13px] flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
        onclick={() => (app.taskDrawer = { mode: 'new' })}
      >
        <Plus class="w-4 h-4 shrink-0" /> 新建任务
      </button>
    </div>
  </header>

  <!-- Mobile Stage Tabs (< 768px: smooth single-column touch board!) -->
  <div class="md:hidden px-4 pb-2.5 shrink-0">
    <div class="grid grid-cols-4 gap-1 p-1 rounded-xl" style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);">
      {#each columns as col (col.id)}
        {const active = $derived(mobileStage === col.id)}
        {const cnt = $derived(tasksIn(col.id).length)}
        <button
          type="button"
          class="h-8.5 px-1 rounded-lg text-[11.5px] font-medium flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer transition-colors"
          style="
            background: {active ? 'var(--bg-card)' : 'transparent'};
            color: {active ? col.color : 'var(--text-muted)'};
          "
          onclick={() => (mobileStage = col.id)}
        >
          <span>{col.label}</span>
          <span class="font-mono-num text-[11px] opacity-80">{cnt}</span>
        </button>
      {/each}
    </div>
  </div>

  <!-- Mobile Single Active Column -->
  <div class="md:hidden flex-1 overflow-y-auto px-4 pb-5 space-y-2.5">
    {#each tasksIn(mobileStage) as t (t.id)}
      {const prio = $derived(taskPriority(t))}
      {const tags = $derived(taskTags(t))}
      {const span = $derived(humanTaskSpan(t))}
      {const proj = $derived(projectOf(t))}
      {const rep = $derived(repeatLabel(t.repeat, t.repeat_extra))}
      {const subDone = $derived(t.subtasks.filter((s) => s.done).length)}
      <div class="surface-card p-3.5 space-y-2">
        <div class="flex items-start gap-2.5">
          <button
            type="button"
            aria-label="完成任务"
            class="w-5 h-5 mt-0.5 rounded-[5px] flex items-center justify-center shrink-0 cursor-pointer"
            style="border: 1.5px solid {prio === '高' ? 'var(--danger)' : prio === '中' ? 'var(--warning)' : 'var(--border-strong)'};"
            onclick={() => app.toggleTask(t.id)}
          ></button>
          <button
            type="button"
            class="flex-1 min-w-0 text-left text-[14px] font-medium leading-snug cursor-pointer"
            onclick={() => (app.taskDrawer = { mode: 'edit', id: t.id })}
          >
            {t.title}
          </button>
          <button
            type="button"
            class="btn-ghost w-7 h-7 flex items-center justify-center shrink-0 cursor-pointer"
            aria-label="移动或操作"
            onclick={(e) => openCardMenu(e, t)}
          >
            <MoreHorizontal class="w-4 h-4" />
          </button>
        </div>

        {#if proj || tags.length > 0}
          <div class="flex items-center flex-wrap gap-1 pl-7.5">
            {#if proj}
              <span class="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded" style="background: var(--bg-subtle); color: var(--text-secondary);">
                <span class="w-1.5 h-1.5 rounded-full" style="background: {proj.color};"></span>
                {proj.name}
              </span>
            {/if}
            {#each tags as tg}
              <span class="text-[11px] px-1.5 py-0.5 rounded" style="background: var(--accent-soft); color: var(--accent);">#{tg}</span>
            {/each}
          </div>
        {/if}

        <div class="flex items-center justify-between pl-7.5 text-[11.5px]" style="color: var(--text-muted);">
          <div class="flex items-center gap-2">
            {#if span}
              <span class="inline-flex items-center gap-1 font-mono-num" style="color: {mobileStage === 'overdue' ? 'var(--danger)' : 'var(--text-secondary)'};">
                <Calendar class="w-3 h-3" /> {span}
              </span>
            {/if}
            {#if rep}<Repeat class="w-3 h-3" />{/if}
            {#if t.subtasks.length > 0}
              <span class="inline-flex items-center gap-1 font-mono-num"><CheckSquare class="w-3 h-3" /> {subDone}/{t.subtasks.length}</span>
            {/if}
          </div>
        </div>
      </div>
    {/each}

    {#if tasksIn(mobileStage).length === 0}
      <div class="surface-card py-10 text-center text-[13px]" style="color: var(--text-muted);">
        该阶段暂无任务
      </div>
    {/if}

    {#if mobileStage !== 'overdue'}
      <button
        type="button"
        class="w-full btn-outline h-10 text-[13px] flex items-center justify-center gap-1.5 cursor-pointer"
        onclick={() =>
          (app.taskDrawer = {
            mode: 'new',
            presetDate:
              mobileStage === 'today'
                ? toDateStr(today)
                : mobileStage === 'later'
                  ? toDateStr(addDays(today, 2))
                  : null,
          })}
      >
        <Plus class="w-4 h-4" /> 在「{columns.find((c) => c.id === mobileStage)?.label}」添加任务
      </button>
    {/if}
  </div>

  <!-- Desktop 4 Independent Scrollable Columns (Never clip cards outside column bounds!) -->
  <div class="hidden md:block flex-1 overflow-x-auto px-6 pb-5 pt-1">
    <div class="grid grid-cols-4 gap-3.5 h-full min-w-[760px]">
      {#each columns as col (col.id)}
        {const items = $derived(tasksIn(col.id))}
        {const isDropTarget = $derived(dragOverStage === col.id && dragTask && dragTask.fromStage !== col.id && col.id !== 'overdue')}
        <div
          class="flex flex-col h-full rounded-xl border overflow-hidden transition-colors"
          style="
            background: {isDropTarget ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
            border-color: {isDropTarget ? 'var(--accent)' : 'var(--border-subtle)'};
          "
          role="region"
          aria-label={col.label}
          ondragover={(e) => {
            if (col.id !== 'overdue') {
              e.preventDefault();
              dragOverStage = col.id;
            }
          }}
          ondragleave={() => {
            if (dragOverStage === col.id) dragOverStage = null;
          }}
          ondrop={() => onDropColumn(col.id)}
        >
          <!-- Column Header -->
          <div class="flex items-center justify-between px-3.5 h-11 border-b shrink-0" style="border-color: var(--border-subtle);">
            <div class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full" style="background: {col.color};"></span>
              <span class="text-[13.5px] font-semibold">{col.label}</span>
            </div>
            <span class="text-[12px] font-mono-num px-1.5 py-0.5 rounded" style="background: var(--bg-card); color: var(--text-muted);">
              {items.length}
            </span>
          </div>

          <!-- Independently Scrollable Cards -->
          <div class="flex-1 overflow-y-auto p-2.5 space-y-2">
            {#each items as t (t.id)}
              {const prio = $derived(taskPriority(t))}
              {const tags = $derived(taskTags(t))}
              {const span = $derived(humanTaskSpan(t))}
              {const proj = $derived(projectOf(t))}
              {const rep = $derived(repeatLabel(t.repeat, t.repeat_extra))}
              {const subDone = $derived(t.subtasks.filter((s) => s.done).length)}

              <div
                role="listitem"
                class="surface-card group p-3 space-y-2 cursor-grab active:cursor-grabbing transition-all hover:border-white/20"
                draggable="true"
                ondragstart={() => (dragTask = { id: t.id, fromStage: col.id })}
                ondragend={() => {
                  dragTask = null;
                  dragOverStage = null;
                }}
                oncontextmenu={(e) => openCardMenu(e, t)}
              >
                <div class="flex items-start gap-2">
                  <!-- Direct Checkbox on Board Card! -->
                  <button
                    type="button"
                    class="w-4 h-4 mt-0.5 rounded-[4px] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                    style="border: 1.5px solid {prio === '高' ? 'var(--danger)' : prio === '中' ? 'var(--warning)' : 'var(--border-strong)'};"
                    title="直接完成任务"
                    onclick={(e) => {
                      e.stopPropagation();
                      app.toggleTask(t.id);
                    }}
                  >
                    <Check class="w-2.5 h-2.5 opacity-0 group-hover:opacity-60" />
                  </button>

                  <button
                    type="button"
                    class="flex-1 min-w-0 text-left text-[13.5px] font-medium leading-snug cursor-pointer"
                    onclick={() => (app.taskDrawer = { mode: 'edit', id: t.id })}
                  >
                    {t.title}
                  </button>

                  <button
                    type="button"
                    class="btn-ghost w-6 h-6 opacity-0 group-hover:opacity-100 flex items-center justify-center shrink-0 cursor-pointer"
                    title="开始专注"
                    onclick={async (e) => {
                      e.stopPropagation();
                      await app.startFocus('countdown', app.prefs?.focus_default_mins ?? 25, {
                        kind: 'task',
                        id: t.id,
                        title: t.title,
                      });
                      app.focusPopoverOpen = true;
                    }}
                  >
                    <Timer class="w-3.5 h-3.5" />
                  </button>
                </div>

                <!-- Tags & Project -->
                {#if proj || tags.length > 0}
                  <div class="flex items-center flex-wrap gap-1">
                    {#if proj}
                      <span class="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded" style="background: var(--bg-subtle); color: var(--text-secondary);">
                        <span class="w-1.5 h-1.5 rounded-full" style="background: {proj.color};"></span>
                        {proj.name}
                      </span>
                    {/if}
                    {#each tags.slice(0, 3) as tg}
                      <span class="text-[11px] px-1.5 py-0.5 rounded" style="background: var(--accent-soft); color: var(--accent);">
                        #{tg}
                      </span>
                    {/each}
                  </div>
                {/if}

                <!-- Card Footer Meta -->
                <div class="flex items-center justify-between gap-2 text-[11.5px]" style="color: var(--text-muted);">
                  <div class="flex items-center gap-2 min-w-0">
                    {#if span}
                      <span class="inline-flex items-center gap-1 font-mono-num" style="color: {col.id === 'overdue' ? 'var(--danger)' : 'var(--text-secondary)'};">
                        <Calendar class="w-3 h-3" /> {span}
                      </span>
                    {/if}
                    {#if rep}
                      <Repeat class="w-3 h-3 shrink-0" />
                    {/if}
                  </div>
                  {#if t.subtasks.length > 0}
                    <span class="inline-flex items-center gap-1 font-mono-num shrink-0">
                      <CheckSquare class="w-3 h-3" /> {subDone}/{t.subtasks.length}
                    </span>
                  {/if}
                </div>
              </div>
            {/each}

            {#if items.length === 0 && addingStage !== col.id}
              <div class="py-8 text-center text-[12px]" style="color: var(--text-muted);">
                {col.id === 'overdue' ? '没有逾期任务' : '拖动任务到此栏'}
              </div>
            {/if}

            <!-- Inline Quick Add in Column -->
            {#if col.canAdd}
              {#if addingStage === col.id}
                <div class="surface-card p-2.5 space-y-2">
                  <input
                    type="text"
                    bind:value={inlineTitle}
                    placeholder="输入任务标题，回车添加..."
                    class="input-base w-full h-8 px-2.5 text-[13px]"
                    onkeydown={(e) => {
                      if (e.key === 'Enter') submitInline(col.id);
                      if (e.key === 'Escape') addingStage = null;
                    }}
                  />
                  <div class="flex justify-end gap-1.5">
                    <button type="button" class="btn-ghost text-[12px] px-2 py-1 cursor-pointer" onclick={() => (addingStage = null)}>取消</button>
                    <button type="button" class="btn-primary text-[12px] px-2.5 py-1 cursor-pointer" onclick={() => submitInline(col.id)}>添加</button>
                  </div>
                </div>
              {:else}
                <button
                  type="button"
                  class="w-full btn-ghost h-8 text-[12px] flex items-center justify-center gap-1 cursor-pointer"
                  onclick={() => {
                    addingStage = col.id;
                    inlineTitle = '';
                  }}
                >
                  <Plus class="w-3.5 h-3.5" /> 添加任务
                </button>
              {/if}
            {/if}
          </div>
        </div>
      {/each}
    </div>
  </div>
</div>
