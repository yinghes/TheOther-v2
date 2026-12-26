<script lang="ts">
  import {
    ArrowUpDown,
    Calendar,
    Check,
    CheckSquare,
    Clock,
    Flag,
    GripVertical,
    MoreHorizontal,
    Plus,
    Repeat,
    Search,
    Timer,
    Trash2,
    X,
  } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import {
    addDays,
    humanTaskSpan,
    repeatLabel,
    taskPriority,
    taskSpanStr,
    taskStage,
    taskTags,
    toDateStr,
  } from '../lib/date';
  import { matchQuery } from '../lib/search';
  import type { Task } from '../lib/types';
  import SelectMenu from '../components/SelectMenu.svelte';

  const SORT_OPTIONS = [
    { value: 'manual', label: '手动排序', subtitle: '按自定义顺序排列' },
    { value: 'due', label: '按截止日', subtitle: '临近截止的任务优先显示' },
    { value: 'priority', label: '按优先级', subtitle: '高优 → 中优 → 低优' },
    { value: 'created', label: '按创建时间', subtitle: '最新创建的排在最前面' },
  ];

  let quickTitle = $state('');
  let quickDue = $state<string | null>(null);
  let quickPriority = $state<'' | '低' | '中' | '高'>('');
  let dragTaskId = $state<number | null>(null);
  let dragOverId = $state<number | null>(null);

  const today = $derived(app.todayDate);
  const todayKey = $derived(app.todayKey);
  const tomorrowKey = $derived(toDateStr(addDays(today, 1)));

  let currentProject = $derived.by(() => {
    if (app.selectedProjectId === 'inbox') return { id: 'inbox', name: '收集箱', color: '' };
    if (app.selectedProjectId) {
      return app.projects.find((p) => p.id === app.selectedProjectId) ?? null;
    }
    return null;
  });

  let sortBy = $derived(app.prefs?.sort_by ?? 'manual');
  let flatMode = $derived(app.prefs?.flat ?? false);

  function prioWeight(t: Task): number {
    const p = taskPriority(t);
    return p === '高' ? 3 : p === '中' ? 2 : p === '低' ? 1 : 0;
  }

  let filteredTasks = $derived.by(() => {
    const q = app.searchQuery.trim();
    let list = app.tasks.filter((t) => {
      // Project scope
      if (app.selectedProjectId === 'inbox' && t.project_id) return false;
      if (app.selectedProjectId && app.selectedProjectId !== 'inbox' && t.project_id !== app.selectedProjectId) {
        return false;
      }
      // Smart tab
      const stage = taskStage(t, today);
      if (app.listSmartTab === 'open' && t.done) return false;
      if (app.listSmartTab === 'done' && !t.done) return false;
      if (app.listSmartTab === 'today' && (t.done || stage !== 'today')) return false;
      if (app.listSmartTab === 'overdue' && (t.done || stage !== 'overdue')) return false;

      // Priority
      if (app.priorityFilter && taskPriority(t) !== app.priorityFilter) return false;
      // Tag
      if (app.tagFilter && !taskTags(t).includes(app.tagFilter)) return false;
      // Search (supports Pinyin!)
      if (q) {
        const score = matchQuery(q, t.title, t.notes, taskTags(t).join(' '));
        if (score <= 0) return false;
      }
      return true;
    });

    // Sort
    list = [...list].sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      if (sortBy === 'due') {
        const da = taskSpanStr(a)?.[1] ?? '9999-99-99';
        const db = taskSpanStr(b)?.[1] ?? '9999-99-99';
        return da.localeCompare(db) || a.order - b.order;
      }
      if (sortBy === 'priority') {
        return prioWeight(b) - prioWeight(a) || a.order - b.order;
      }
      if (sortBy === 'created') {
        return b.created - a.created;
      }
      return a.order - b.order;
    });

    return list;
  });

  let groupedSections = $derived.by(() => {
    if (flatMode || app.listSmartTab === 'done') {
      return [{ key: 'all', title: '', tone: '', items: filteredTasks }];
    }
    const groups: Array<{ key: string; title: string; tone: string; items: Task[] }> = [
      { key: 'overdue', title: '逾期', tone: 'var(--danger)', items: [] },
      { key: 'today', title: '今天', tone: 'var(--accent)', items: [] },
      { key: 'later', title: '之后', tone: 'var(--text-secondary)', items: [] },
      { key: 'unscheduled', title: '无日期', tone: 'var(--text-muted)', items: [] },
      { key: 'done', title: '已完成', tone: 'var(--text-muted)', items: [] },
    ];
    for (const t of filteredTasks) {
      if (t.done) {
        groups[4].items.push(t);
      } else {
        const st = taskStage(t, today);
        const target = groups.find((g) => g.key === st);
        target?.items.push(t);
      }
    }
    return groups.filter((g) => g.items.length > 0);
  });

  function projectOf(t: Task) {
    if (!t.project_id) return null;
    return app.projects.find((p) => p.id === t.project_id) ?? null;
  }

  async function submitQuickTask() {
    const title = quickTitle.trim();
    if (!title) return;
    await app.createTask({
      title,
      due: quickDue,
      priority: quickPriority || null,
      project_id:
        app.selectedProjectId && app.selectedProjectId !== 'inbox'
          ? app.selectedProjectId
          : null,
      tags: app.tagFilter ? [app.tagFilter] : [],
    });
    quickTitle = '';
    quickDue = null;
    quickPriority = '';
  }

  function openTaskContextMenu(e: MouseEvent, t: Task) {
    app.openContextMenu(
      e,
      [
        {
          label: t.done ? '标记为未完成' : '标记为已完成',
          onClick: () => app.toggleTask(t.id),
        },
        {
          label: '编辑详情',
          onClick: () => (app.taskDrawer = { mode: 'edit', id: t.id }),
        },
        {
          label: '开始专注计时',
          disabled: t.done,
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
        { label: '安排到今天', onClick: () => app.restageTask(t.id, 'today') },
        { label: '安排到明天', onClick: () => app.restageTask(t.id, 'tomorrow') },
        { label: '清除日期（待安排）', onClick: () => app.restageTask(t.id, 'unscheduled') },
        { label: '', divider: true },
        {
          label: '转为习惯打卡',
          disabled: t.done,
          onClick: () => app.importTaskToHabit(t.id),
        },
        {
          label: '删除任务',
          danger: true,
          onClick: () => app.deleteTask(t.id),
        },
      ],
      t.title
    );
  }

  async function onDropTask(target: Task) {
    if (dragTaskId == null || dragTaskId === target.id) {
      dragTaskId = null;
      dragOverId = null;
      return;
    }
    const ordered = filteredTasks;
    const targetIdx = ordered.findIndex((x) => x.id === target.id);
    if (targetIdx >= 0) {
      const prev = ordered[targetIdx - 1];
      const newOrder = prev ? (prev.order + target.order) / 2 : target.order - 1;
      await app.reorderTask(dragTaskId, newOrder);
    }
    dragTaskId = null;
    dragOverId = null;
  }
</script>

<div class="h-full overflow-y-auto">
  <div class="max-w-[920px] mx-auto px-4 py-4 md:px-6 md:py-6 space-y-3.5 md:space-y-4">
    <!-- Clean Single-Row Header -->
    <header class="flex items-center justify-between gap-3">
      <div class="flex items-center gap-2 min-w-0">
        {#if currentProject?.color}
          <span class="w-3 h-3 rounded-full shrink-0" style="background: {currentProject.color};"></span>
        {/if}
        <h1 class="text-[20px] md:text-[22px] font-semibold tracking-tight truncate">
          {currentProject ? currentProject.name : '清单'}
        </h1>
        <span class="text-[12px] font-mono-num px-2 py-0.5 rounded-md shrink-0" style="background: var(--bg-subtle); color: var(--text-muted);">
          {filteredTasks.length}
        </span>
      </div>

      <div class="flex items-center gap-2">
        <!-- Live Search (Desktop inline; mobile uses top search/command icon) -->
        <div class="hidden sm:block relative w-48 md:w-52">
          <Search class="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style="color: var(--text-muted);" />
          <input
            type="text"
            bind:value={app.searchQuery}
            placeholder="搜索任务或标签..."
            class="input-base w-full h-8.5 pl-8 pr-7 text-[12.5px]"
          />
          {#if app.searchQuery}
            <button
              type="button"
              class="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
              style="color: var(--text-muted);"
              onclick={() => (app.searchQuery = '')}
            >
              <X class="w-3.5 h-3.5" />
            </button>
          {/if}
        </div>

        <button
          type="button"
          class="btn-primary h-8.5 px-3 md:px-3.5 text-[12.5px] md:text-[13px] flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap"
          onclick={() =>
            (app.taskDrawer = {
              mode: 'new',
              presetProjectId:
                app.selectedProjectId && app.selectedProjectId !== 'inbox'
                  ? app.selectedProjectId
                  : null,
            })}
        >
          <Plus class="w-4 h-4 shrink-0" /> 新建任务
        </button>
      </div>
    </header>

    <!-- Always-Visible Inline Quick-Add Bar (Stacks cleanly on mobile so chips never overflow!) -->
    <div
      class="surface-card flex flex-col md:flex-row md:items-center gap-2 px-3 py-2.5 md:py-0 md:h-11 transition-colors overflow-hidden"
      style="border-color: {quickTitle.trim() ? 'var(--accent-ring)' : 'var(--border-subtle)'};"
    >
      <div class="flex items-center gap-2 flex-1 min-w-0">
        <Plus class="w-4 h-4 shrink-0" style="color: var(--text-muted);" />
        <input
          type="text"
          enterkeyhint="done"
          bind:value={quickTitle}
          placeholder={app.isMobile ? '添加一条待办任务...' : '添加一条待办任务，按回车立即创建...'}
          class="flex-1 min-w-0 w-full bg-transparent border-0 outline-none text-[13.5px]"
          style="color: var(--text-primary);"
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submitQuickTask();
            }
          }}
        />
        {#if quickTitle.trim()}
          <button
            type="button"
            class="md:hidden btn-primary h-7 px-3 text-[12px] shrink-0 whitespace-nowrap cursor-pointer"
            onclick={submitQuickTask}
          >
            添加
          </button>
        {/if}
      </div>

      <div
        class="flex items-center justify-between md:justify-end gap-2 pt-2 md:pt-0 border-t md:border-t-0 shrink-0"
        style="border-color: var(--border-subtle);"
      >
        <span class="md:hidden text-[11px]" style="color: var(--text-muted);">快捷设置</span>
        <div class="flex items-center gap-1 flex-wrap">
          <button
            type="button"
            class="h-6.5 px-2.5 md:px-2 rounded-md text-[11.5px] whitespace-nowrap cursor-pointer transition-colors"
            style="
              background: {quickDue === todayKey ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
              color: {quickDue === todayKey ? 'var(--accent)' : 'var(--text-muted)'};
            "
            onclick={() => (quickDue = quickDue === todayKey ? null : todayKey)}
          >
            今天
          </button>
          <button
            type="button"
            class="h-6.5 px-2.5 md:px-2 rounded-md text-[11.5px] whitespace-nowrap cursor-pointer transition-colors"
            style="
              background: {quickDue === tomorrowKey ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
              color: {quickDue === tomorrowKey ? 'var(--accent)' : 'var(--text-muted)'};
            "
            onclick={() => (quickDue = quickDue === tomorrowKey ? null : tomorrowKey)}
          >
            明天
          </button>
          <button
            type="button"
            class="h-6.5 px-2.5 md:px-2 rounded-md text-[11.5px] whitespace-nowrap cursor-pointer transition-colors flex items-center gap-1"
            style="
              background: {quickPriority === '高' ? 'var(--danger-soft)' : 'var(--bg-subtle)'};
              color: {quickPriority === '高' ? 'var(--danger)' : 'var(--text-muted)'};
            "
            onclick={() => (quickPriority = quickPriority === '高' ? '' : '高')}
          >
            <Flag class="w-3 h-3 shrink-0" /> 高优
          </button>
          {#if quickTitle.trim()}
            <button
              type="button"
              class="hidden md:inline-flex items-center btn-primary h-7 px-3 text-[12px] ml-1 shrink-0 whitespace-nowrap cursor-pointer"
              onclick={submitQuickTask}
            >
              添加
            </button>
          {/if}
        </div>
      </div>
    </div>

    <!-- Filter & Sort Toolbar -->
    <div class="flex flex-wrap items-center justify-between gap-2.5">
      <!-- Smart Tabs -->
      <div class="w-full sm:w-auto grid grid-cols-5 sm:flex items-center gap-1 p-0.5 rounded-lg" style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);">
        {#each [['open', '未完成'], ['today', '今天'], ['overdue', '逾期'], ['done', '已完成'], ['all', '全部']] as [k, lbl]}
          {const active = $derived(app.listSmartTab === k)}
          <button
            type="button"
            class="h-7 px-1.5 sm:px-2.5 rounded-md text-[12px] font-medium whitespace-nowrap transition-colors cursor-pointer"
            style="
              background: {active ? 'var(--bg-card)' : 'transparent'};
              color: {active ? (k === 'overdue' ? 'var(--danger)' : 'var(--text-primary)') : 'var(--text-muted)'};
            "
            onclick={() => (app.listSmartTab = k as typeof app.listSmartTab)}
          >
            {lbl}
          </button>
        {/each}
      </div>

      <!-- Right Controls: Priority + Group/Flat + Custom Sort Picker -->
      <div class="w-full sm:w-auto flex flex-wrap items-center justify-between sm:justify-end gap-2">
        <div class="flex items-center gap-1">
          {#each ['高', '中', '低'] as p}
            {const active = $derived(app.priorityFilter === p)}
            <button
              type="button"
              class="h-7 px-2 rounded-md text-[11.5px] whitespace-nowrap cursor-pointer transition-colors"
              style="
                background: {active ? (p === '高' ? 'var(--danger-soft)' : p === '中' ? 'var(--warning-soft)' : 'var(--accent-soft)') : 'transparent'};
                color: {active ? (p === '高' ? 'var(--danger)' : p === '中' ? 'var(--warning)' : 'var(--accent)') : 'var(--text-muted)'};
                border: 1px solid {active ? 'transparent' : 'var(--border-subtle)'};
              "
              onclick={() => (app.priorityFilter = active ? '' : (p as '高' | '中' | '低'))}
            >
              {p}优
            </button>
          {/each}
        </div>

        <div class="flex items-center gap-1.5">
          <button
            type="button"
            class="btn-outline h-7 px-2.5 text-[11.5px] whitespace-nowrap cursor-pointer"
            onclick={() => app.updatePrefs({ flat: !flatMode })}
          >
            {flatMode ? '平铺' : '分组'}
          </button>

          <div class="flex items-center gap-1">
            <ArrowUpDown class="w-3.5 h-3.5 shrink-0" style="color: var(--text-muted);" />
            <SelectMenu
              value={sortBy}
              options={SORT_OPTIONS}
              title="任务排序方式"
              size="sm"
              align="right"
              onchange={(val) => app.updatePrefs({ sort_by: val })}
            />
          </div>
        </div>
      </div>
    </div>

    <!-- Tag Filter Pills (Readable text pills!) -->
    {#if app.allTags.length > 0}
      <div class="flex items-center flex-wrap gap-1.5">
        {#each app.allTags as tag}
          {const active = $derived(app.tagFilter === tag)}
          <button
            type="button"
            class="h-6 px-2.5 rounded-full text-[11.5px] cursor-pointer transition-colors"
            style="
              background: {active ? 'var(--accent)' : 'var(--bg-subtle)'};
              color: {active ? 'var(--on-accent)' : 'var(--text-secondary)'};
            "
            onclick={() => (app.tagFilter = active ? null : tag)}
          >
            #{tag}
          </button>
        {/each}
        {#if app.tagFilter || app.priorityFilter || app.searchQuery}
          <button
            type="button"
            class="text-[11.5px] px-2 cursor-pointer"
            style="color: var(--text-muted);"
            onclick={() => {
              app.tagFilter = null;
              app.priorityFilter = '';
              app.searchQuery = '';
            }}
          >
            重置筛选
          </button>
        {/if}
      </div>
    {/if}

    <!-- Task Sections -->
    {#if filteredTasks.length === 0}
      <div class="surface-card p-8 md:p-10 text-center space-y-2.5">
        <p class="text-[14px]" style="color: var(--text-secondary);">当前视图下没有任务</p>
        <p class="text-[12.5px]" style="color: var(--text-muted);">
          {app.isMobile
            ? '在上方输入标题快速添加，或点击下方按钮新建完整任务。'
            : '在上方输入框直接键入回车，或按 N 打开完整编辑抽屉。'}
        </p>
        <button
          type="button"
          class="btn-primary h-8.5 px-4 text-[12.5px] cursor-pointer mt-1"
          onclick={() => (app.taskDrawer = { mode: 'new' })}
        >
          新建任务
        </button>
      </div>
    {:else}
      <div class="space-y-5">
        {#each groupedSections as sec (sec.key)}
          <section class="space-y-1.5">
            {#if sec.title}
              <div class="flex items-center gap-2 px-1">
                <span class="text-[12.5px] font-semibold" style="color: {sec.tone};">{sec.title}</span>
                <span class="text-[11.5px] font-mono-num" style="color: var(--text-muted);">{sec.items.length}</span>
              </div>
            {/if}

            <div class="space-y-1.5">
              {#each sec.items as t (t.id)}
                {const prio = $derived(taskPriority(t))}
                {const tags = $derived(taskTags(t))}
                {const spanText = $derived(humanTaskSpan(t))}
                {const stage = $derived(taskStage(t, today))}
                {const proj = $derived(projectOf(t))}
                {const subDone = $derived(t.subtasks.filter((s) => s.done).length)}
                {const rep = $derived(repeatLabel(t.repeat, t.repeat_extra))}

                <div
                  role="listitem"
                  class="surface-card group flex items-center gap-2.5 px-3 py-2.5 transition-all"
                  style="
                    border-color: {dragOverId === t.id ? 'var(--accent)' : 'var(--border-subtle)'};
                    opacity: {t.done ? 0.58 : 1};
                  "
                  draggable={sortBy === 'manual'}
                  ondragstart={() => (dragTaskId = t.id)}
                  ondragover={(e) => {
                    if (sortBy === 'manual') {
                      e.preventDefault();
                      dragOverId = t.id;
                    }
                  }}
                  ondragleave={() => {
                    if (dragOverId === t.id) dragOverId = null;
                  }}
                  ondrop={() => onDropTask(t)}
                  ondragend={() => {
                    dragTaskId = null;
                    dragOverId = null;
                  }}
                  oncontextmenu={(e) => openTaskContextMenu(e, t)}
                >
                  <!-- Drag Handle (visible on row hover in desktop manual sort) -->
                  {#if sortBy === 'manual'}
                    <div class="hidden md:block opacity-0 group-hover:opacity-60 hover:!opacity-100 cursor-grab shrink-0 -ml-1 transition-opacity" style="color: var(--text-muted);" title="拖动排序">
                      <GripVertical class="w-4 h-4" />
                    </div>
                  {/if}

                  <!-- Crisp Touch-Friendly Checkbox -->
                  <button
                    type="button"
                    class="w-5 h-5 md:w-[18px] md:h-[18px] rounded-[5px] flex items-center justify-center shrink-0 transition-all cursor-pointer"
                    style="
                      background: {t.done ? 'var(--accent)' : 'transparent'};
                      border: 1.5px solid {t.done ? 'var(--accent)' : prio === '高' ? 'var(--danger)' : prio === '中' ? 'var(--warning)' : 'var(--border-strong)'};
                      color: var(--on-accent);
                    "
                    title={t.done ? '标记为未完成' : '完成任务'}
                    onclick={() => app.toggleTask(t.id)}
                  >
                    {#if t.done}
                      <Check class="w-3 h-3" strokeWidth={2.8} />
                    {/if}
                  </button>

                  <!-- Main Clickable Content -->
                  <button
                    type="button"
                    class="flex-1 min-w-0 text-left cursor-pointer space-y-1"
                    onclick={() => (app.taskDrawer = { mode: 'edit', id: t.id })}
                  >
                    <div class="flex items-center gap-2 min-w-0">
                      <span
                        class="text-[14px] font-medium truncate"
                        style="color: var(--text-primary); text-decoration: {t.done ? 'line-through' : 'none'};"
                      >
                        {t.title}
                      </span>
                      {#if prio === '高'}
                        <span class="text-[10.5px] px-1.5 py-0.5 rounded font-medium shrink-0" style="background: var(--danger-soft); color: var(--danger);">高</span>
                      {:else if prio === '中'}
                        <span class="text-[10.5px] px-1.5 py-0.5 rounded font-medium shrink-0" style="background: var(--warning-soft); color: var(--warning);">中</span>
                      {/if}
                    </div>

                    <!-- Readable Metadata Row (Real Tag Pills, Project, Subtasks, Repeat, Focus!) -->
                    {#if tags.length > 0 || proj || t.subtasks.length > 0 || rep || t.focus_mins > 0}
                      <div class="flex items-center flex-wrap gap-1.5 text-[11.5px]" style="color: var(--text-muted);">
                        {#if proj && !currentProject}
                          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded" style="background: var(--bg-subtle); color: var(--text-secondary);">
                            <span class="w-1.5 h-1.5 rounded-full" style="background: {proj.color};"></span>
                            {proj.name}
                          </span>
                        {/if}
                        {#each tags as tg}
                          <span class="px-1.5 py-0.5 rounded" style="background: var(--accent-soft); color: var(--accent);">
                            #{tg}
                          </span>
                        {/each}
                        {#if t.subtasks.length > 0}
                          <span class="inline-flex items-center gap-1 font-mono-num">
                            <CheckSquare class="w-3 h-3" /> {subDone}/{t.subtasks.length}
                          </span>
                        {/if}
                        {#if rep}
                          <span class="inline-flex items-center gap-1">
                            <Repeat class="w-3 h-3" /> {rep}
                          </span>
                        {/if}
                        {#if t.focus_mins > 0}
                          <span class="inline-flex items-center gap-1 font-mono-num" style="color: var(--accent);">
                            <Clock class="w-3 h-3" /> {t.focus_mins}m
                          </span>
                        {/if}
                      </div>
                    {/if}
                  </button>

                  <!-- Right Column: Due Date + Separate Non-Overlapping Hover Actions! -->
                  <div class="flex items-center gap-2 shrink-0">
                    {#if spanText}
                      <span
                        class="inline-flex items-center gap-1 text-[12px] font-mono-num px-2 py-0.5 rounded-md"
                        style="
                          background: {!t.done && stage === 'overdue' ? 'var(--danger-soft)' : !t.done && stage === 'today' ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
                          color: {!t.done && stage === 'overdue' ? 'var(--danger)' : !t.done && stage === 'today' ? 'var(--accent)' : 'var(--text-secondary)'};
                        "
                      >
                        <Calendar class="w-3 h-3" /> {spanText}
                      </span>
                    {/if}

                    <div class="hidden md:group-hover:flex items-center gap-0.5">
                      {#if !t.done}
                        <button
                          type="button"
                          class="btn-ghost w-7 h-7 flex items-center justify-center cursor-pointer"
                          title="开始专注"
                          onclick={async () => {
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
                      {/if}
                      <button
                        type="button"
                        class="btn-ghost w-7 h-7 flex items-center justify-center cursor-pointer"
                        style="color: var(--danger);"
                        title="删除任务"
                        onclick={() => app.deleteTask(t.id)}
                      >
                        <Trash2 class="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <!-- Mobile touch menu button (no hover/right-click needed!) -->
                    <button
                      type="button"
                      class="md:hidden btn-ghost w-7 h-7 flex items-center justify-center cursor-pointer"
                      aria-label="更多操作"
                      onclick={(e) => openTaskContextMenu(e, t)}
                    >
                      <MoreHorizontal class="w-4 h-4" />
                    </button>
                  </div>
                </div>
              {/each}
            </div>
          </section>
        {/each}
      </div>
    {/if}
  </div>
</div>
