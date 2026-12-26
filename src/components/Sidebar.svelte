<script lang="ts">
  import {
    Calendar,
    CheckCircle2,
    Columns3,
    Command,
    FolderPlus,
    Inbox,
    ListTodo,
    Moon,
    PanelLeftClose,
    PanelLeftOpen,
    Pause,
    Play,
    Redo2,
    Settings,
    Sun,
    Timer,
    TrendingUp,
    Undo2,
  } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import { updater } from '../lib/updater.svelte';
  import { formatDurationSecs, habitHit, habitIsScheduled } from '../lib/date';
  import type { PageId } from '../lib/types';

  const PROJECT_COLORS = ['#7C6FF7', '#34D399', '#FBBF24', '#F87171', '#38BDF8', '#EC4899'];

  let addingProject = $state(false);
  let newProjName = $state('');
  let newProjColor = $state(PROJECT_COLORS[0]);
  let editingProjId = $state<string | null>(null);
  let editProjName = $state('');
  let editProjColor = $state(PROJECT_COLORS[0]);

  let collapsed = $derived(app.prefs?.sidebar_collapsed ?? false);
  let isLight = $derived(app.prefs?.theme_mode === 'light');

  const today = $derived(app.todayDate);
  const todayKey = $derived(app.todayKey);

  let activeHabits = $derived(app.habits.filter((h) => !h.archived));
  let scheduledTodayHabits = $derived(activeHabits.filter((h) => habitIsScheduled(h, today)));
  let doneHabitsToday = $derived(scheduledTodayHabits.filter((h) => habitHit(h, todayKey)).length);
  let openTasksCount = $derived(app.tasks.filter((t) => !t.done).length);
  let inboxCount = $derived(app.tasks.filter((t) => !t.done && !t.project_id).length);
  let inboxActive = $derived((app.page === 'list' || app.page === 'board') && app.selectedProjectId === 'inbox');

  function projectCount(id: string): number {
    return app.tasks.filter((t) => !t.done && t.project_id === id).length;
  }

  const navItems: Array<{ id: PageId; label: string; key: string; icon: typeof CheckCircle2 }> = [
    { id: 'checkin', label: '打卡', key: '1', icon: CheckCircle2 },
    { id: 'records', label: '记录', key: '2', icon: TrendingUp },
    { id: 'list', label: '清单', key: '3', icon: ListTodo },
    { id: 'board', label: '看板', key: '4', icon: Columns3 },
    { id: 'calendar', label: '日历', key: '5', icon: Calendar },
  ];

  async function submitNewProject() {
    const name = newProjName.trim();
    if (!name) {
      addingProject = false;
      return;
    }
    await app.createProject(name, newProjColor);
    newProjName = '';
    addingProject = false;
  }

  async function submitEditProject() {
    if (!editingProjId) return;
    const name = editProjName.trim();
    if (name) {
      await app.updateProject(editingProjId, name, editProjColor);
    }
    editingProjId = null;
  }

  function selectProject(pid: string | null) {
    app.selectedProjectId = pid;
    if (app.page !== 'list' && app.page !== 'board') {
      app.setPage('list');
    }
  }

  function openProjectMenu(e: MouseEvent, id: string, name: string, color: string) {
    app.openContextMenu(e, [
      {
        label: '重命名清单',
        onClick: () => {
          editingProjId = id;
          editProjName = name;
          editProjColor = color;
        },
      },
      {
        label: '删除清单',
        danger: true,
        onClick: () => app.deleteProject(id),
      },
    ]);
  }

  let focus = $derived(app.focus);
  let focusRunning = $derived(focus?.phase === 'running' || focus?.phase === 'paused');
  let focusDisplay = $derived.by(() => {
    if (!focus) return '25:00';
    return focus.mode === 'stopwatch'
      ? formatDurationSecs(focus.elapsed_secs)
      : formatDurationSecs(focus.remaining_secs);
  });
</script>

<aside
  class="hidden md:flex flex-col h-full shrink-0 border-r select-none transition-[width] duration-150"
  style="width: {collapsed ? '62px' : '228px'}; background: var(--bg-sidebar); border-color: var(--border-subtle);"
>
  <!-- Top Brand + Collapse -->
  <div class="flex items-center justify-between px-3 h-13 shrink-0">
    {#if !collapsed}
      <div class="flex items-center gap-2.5 min-w-0">
        <div
          class="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 font-semibold text-xs tracking-tight"
          style="background: var(--accent-soft); color: var(--accent); border: 1px solid var(--accent-ring);"
        >
          <svg viewBox="0 0 24 24" class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 19L11.2 5.2a.9.9 0 0 1 1.6 0L19 19" />
            <path d="M7.8 14h8.4" />
            <path d="M4.5 18.5L19.5 5.5" stroke="var(--accent)" stroke-width="2.3" />
          </svg>
        </div>
        <span class="font-semibold text-[14px] tracking-tight truncate" style="color: var(--text-primary);">
          The Other
        </span>
      </div>
    {/if}
    <button
      class="btn-ghost w-7 h-7 flex items-center justify-center {collapsed ? 'mx-auto' : ''}"
      title={collapsed ? '展开侧栏' : '收起侧栏'}
      onclick={() => app.updatePrefs({ sidebar_collapsed: !collapsed })}
    >
      {#if collapsed}
        <PanelLeftOpen class="w-4 h-4" />
      {:else}
        <PanelLeftClose class="w-4 h-4" />
      {/if}
    </button>
  </div>

  <!-- Search / Command Palette Trigger -->
  <div class="px-2.5 pb-2.5 shrink-0">
    <button
      class="w-full flex items-center gap-2 h-8.5 px-2.5 rounded-lg text-[13px] transition-colors cursor-pointer {collapsed ? 'justify-center px-0' : 'justify-between'}"
      style="background: var(--bg-subtle); border: 1px solid var(--border-subtle); color: var(--text-muted);"
      title="命令面板与搜索 (Ctrl+K)"
      onclick={() => (app.paletteOpen = true)}
    >
      <span class="flex items-center gap-2 min-w-0">
        <Command class="w-3.5 h-3.5 shrink-0" />
        {#if !collapsed}
          <span class="truncate">搜索或命令...</span>
        {/if}
      </span>
      {#if !collapsed}
        <span class="kbd-chip text-[10px]">Ctrl K</span>
      {/if}
    </button>
  </div>

  <!-- Scrollable Navigation & Projects -->
  <div class="flex-1 overflow-y-auto px-2 space-y-4 pb-3">
    <!-- Main Views -->
    <nav class="space-y-0.5">
      {#each navItems as item (item.id)}
        {const Icon = $derived(item.icon)}
        {const active = $derived(app.page === item.id && (item.id !== 'list' || app.selectedProjectId === null))}
        <button
          class="w-full flex items-center gap-2.5 h-9 px-2.5 rounded-lg text-[13.5px] transition-colors cursor-pointer {collapsed ? 'justify-center px-0' : 'justify-between'}"
          style="
            background: {active ? 'var(--accent-soft)' : 'transparent'};
            color: {active ? 'var(--accent)' : 'var(--text-secondary)'};
            font-weight: {active ? '550' : '450'};
          "
          title="{item.label} ({item.key})"
          onclick={() => {
            if (item.id === 'list') app.selectedProjectId = null;
            app.setPage(item.id);
          }}
        >
          <span class="flex items-center gap-2.5 min-w-0">
            <Icon class="w-4 h-4 shrink-0" strokeWidth={active ? 2.1 : 1.75} />
            {#if !collapsed}
              <span class="truncate">{item.label}</span>
            {/if}
          </span>
          {#if !collapsed}
            {#if item.id === 'checkin' && scheduledTodayHabits.length > 0}
              <span
                class="text-[11px] font-mono-num px-1.5 py-0.5 rounded-md"
                style="background: {doneHabitsToday === scheduledTodayHabits.length ? 'var(--success-soft)' : 'var(--bg-subtle)'}; color: {doneHabitsToday === scheduledTodayHabits.length ? 'var(--success)' : 'var(--text-muted)'};"
              >
                {doneHabitsToday}/{scheduledTodayHabits.length}
              </span>
            {:else if item.id === 'list' && openTasksCount > 0}
              <span class="text-[11px] font-mono-num" style="color: var(--text-muted);">
                {openTasksCount}
              </span>
            {/if}
          {/if}
        </button>
      {/each}
    </nav>

    <!-- Projects / Lists -->
    {#if !collapsed}
      <div class="pt-1">
        <div class="flex items-center justify-between px-2.5 mb-1.5">
          <span class="text-[11px] font-medium tracking-wider uppercase" style="color: var(--text-muted);">
            清单分类
          </span>
          <button
            class="btn-ghost w-5 h-5 flex items-center justify-center"
            title="新建清单"
            onclick={() => {
              addingProject = !addingProject;
              newProjName = '';
            }}
          >
            <FolderPlus class="w-3.5 h-3.5" />
          </button>
        </div>

        <div class="space-y-0.5">
          <!-- Inbox -->
          <button
            class="w-full flex items-center justify-between h-8 px-2.5 rounded-lg text-[13px] transition-colors cursor-pointer"
            style="
              background: {inboxActive ? 'var(--bg-active)' : 'transparent'};
              color: {inboxActive ? 'var(--text-primary)' : 'var(--text-secondary)'};
            "
            onclick={() => selectProject('inbox')}
          >
            <span class="flex items-center gap-2.5 min-w-0">
              <Inbox class="w-3.5 h-3.5 shrink-0" style="color: var(--text-muted);" />
              <span class="truncate">收集箱</span>
            </span>
            {#if inboxCount > 0}
              <span class="text-[11px] font-mono-num" style="color: var(--text-muted);">{inboxCount}</span>
            {/if}
          </button>

          {#each app.projects as proj (proj.id)}
            {#if editingProjId === proj.id}
              <div class="p-2 rounded-lg space-y-2" style="background: var(--bg-card); border: 1px solid var(--border-default);">
                <input
                  type="text"
                  bind:value={editProjName}
                  class="input-base w-full h-7 px-2 text-xs"
                  onkeydown={(e) => {
                    if (e.key === 'Enter') submitEditProject();
                    if (e.key === 'Escape') editingProjId = null;
                  }}
                />
                <div class="flex items-center justify-between">
                  <div class="flex gap-1.5">
                    {#each PROJECT_COLORS as c}
                      <button
                        type="button"
                        class="w-4 h-4 rounded-full cursor-pointer transition-transform"
                        style="background: {c}; outline: {editProjColor === c ? '2px solid var(--text-primary)' : 'none'}; outline-offset: 1px;"
                        onclick={() => (editProjColor = c)}
                        aria-label="选择颜色"
                      ></button>
                    {/each}
                  </div>
                  <button class="btn-primary text-[11px] px-2 py-0.5 cursor-pointer" onclick={submitEditProject}>保存</button>
                </div>
              </div>
            {:else}
              {const active = $derived((app.page === 'list' || app.page === 'board') && app.selectedProjectId === proj.id)}
              {const cnt = $derived(projectCount(proj.id))}
              <button
                class="w-full flex items-center justify-between h-8 px-2.5 rounded-lg text-[13px] transition-colors cursor-pointer"
                style="
                  background: {active ? 'var(--bg-active)' : 'transparent'};
                  color: {active ? 'var(--text-primary)' : 'var(--text-secondary)'};
                "
                onclick={() => selectProject(proj.id)}
                oncontextmenu={(e) => openProjectMenu(e, proj.id, proj.name, proj.color)}
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="w-2 h-2 rounded-full shrink-0" style="background: {proj.color};"></span>
                  <span class="truncate">{proj.name}</span>
                </span>
                {#if cnt > 0}
                  <span class="text-[11px] font-mono-num" style="color: var(--text-muted);">{cnt}</span>
                {/if}
              </button>
            {/if}
          {/each}

          {#if addingProject}
            <div class="p-2 rounded-lg space-y-2 mt-1" style="background: var(--bg-card); border: 1px solid var(--border-default);">
              <input
                type="text"
                bind:value={newProjName}
                placeholder="输入清单名称..."
                class="input-base w-full h-7 px-2 text-xs"
                onkeydown={(e) => {
                  if (e.key === 'Enter') submitNewProject();
                  if (e.key === 'Escape') addingProject = false;
                }}
              />
              <div class="flex items-center justify-between">
                <div class="flex gap-1.5">
                  {#each PROJECT_COLORS as c}
                    <button
                      type="button"
                      class="w-4 h-4 rounded-full cursor-pointer"
                      style="background: {c}; outline: {newProjColor === c ? '2px solid var(--text-primary)' : 'none'}; outline-offset: 1px;"
                      onclick={() => (newProjColor = c)}
                      aria-label="选择颜色"
                    ></button>
                  {/each}
                </div>
                <button class="btn-primary text-[11px] px-2 py-0.5 cursor-pointer" onclick={submitNewProject}>添加</button>
              </div>
            </div>
          {/if}
        </div>
      </div>
    {/if}
  </div>

  <!-- Bottom Pinned Focus Pill + Utility Bar -->
  <div class="shrink-0 border-t p-2 space-y-1.5" style="border-color: var(--border-subtle);">
    <!-- Focus Timer Trigger Pill -->
    <div class="relative">
      <div
        class="w-full flex items-center gap-2 rounded-lg px-2.5 h-9 transition-colors cursor-pointer {collapsed ? 'justify-center px-0' : 'justify-between'}"
        style="
          background: {focusRunning ? (focus?.phase === 'paused' ? 'var(--warning-soft)' : 'var(--accent-soft)') : 'var(--bg-subtle)'};
          border: 1px solid {focusRunning ? (focus?.phase === 'paused' ? 'rgba(251,191,36,0.35)' : 'var(--accent-ring)') : 'var(--border-subtle)'};
          color: {focusRunning ? (focus?.phase === 'paused' ? 'var(--warning)' : 'var(--accent)') : 'var(--text-secondary)'};
        "
        role="button"
        tabindex="0"
        title="专注计时器"
        onclick={() => (app.focusPopoverOpen = !app.focusPopoverOpen)}
        onkeydown={(e) => e.key === 'Enter' && (app.focusPopoverOpen = !app.focusPopoverOpen)}
      >
        <span class="flex items-center gap-2 min-w-0">
          <Timer class="w-4 h-4 shrink-0" />
          {#if !collapsed}
            {#if focusRunning}
              <span class="font-mono-num text-[13px] font-semibold">{focusDisplay}</span>
              <span class="text-[11px] truncate opacity-80">{focus?.target.title}</span>
            {:else}
              <span class="text-[13px]">专注计时</span>
            {/if}
          {/if}
        </span>

        {#if !collapsed && focusRunning}
          <button
            type="button"
            class="w-6 h-6 rounded flex items-center justify-center hover:bg-white/10 cursor-pointer shrink-0"
            title={focus?.phase === 'running' ? '暂停' : '继续'}
            onclick={(e) => {
              e.stopPropagation();
              if (focus?.phase === 'running') app.pauseFocus();
              else app.resumeFocus();
            }}
          >
            {#if focus?.phase === 'running'}
              <Pause class="w-3.5 h-3.5" />
            {:else}
              <Play class="w-3.5 h-3.5" />
            {/if}
          </button>
        {/if}
      </div>
    </div>

    <!-- Settings + Theme + Undo/Redo -->
    <div class="flex items-center {collapsed ? 'flex-col gap-1' : 'justify-between gap-1'}">
      <button
        class="relative btn-ghost flex items-center gap-2 h-8 px-2 text-[13px] cursor-pointer {collapsed ? 'w-9 justify-center px-0' : 'flex-1'}"
        style={app.page === 'settings' ? 'background: var(--accent-soft); color: var(--accent);' : ''}
        title={updater.hasUpdate && updater.latest ? `设置与数据（有新版本 v${updater.latest.version}）` : '设置与数据'}
        onclick={() => app.setPage('settings')}
      >
        <span class="relative shrink-0">
          <Settings class="w-4 h-4" />
          {#if updater.hasUpdate && collapsed}
            <span class="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full" style="background: var(--success);"></span>
          {/if}
        </span>
        {#if !collapsed}
          <span class="truncate">设置与数据</span>
          {#if updater.hasUpdate}
            <span class="ml-auto w-2 h-2 rounded-full shrink-0" style="background: var(--success);"></span>
          {/if}
        {/if}
      </button>

      {#if !collapsed}
        <button
          class="btn-ghost w-7.5 h-8 flex items-center justify-center cursor-pointer"
          disabled={!app.payload?.history.can_undo}
          title={app.payload?.history.undo_label ? `撤销：${app.payload.history.undo_label} (Ctrl+Z)` : '无可撤销操作'}
          onclick={() => app.undo()}
        >
          <Undo2 class="w-3.5 h-3.5" />
        </button>
        <button
          class="btn-ghost w-7.5 h-8 flex items-center justify-center cursor-pointer"
          disabled={!app.payload?.history.can_redo}
          title={app.payload?.history.redo_label ? `重做：${app.payload.history.redo_label} (Ctrl+Y)` : '无可重做操作'}
          onclick={() => app.redo()}
        >
          <Redo2 class="w-3.5 h-3.5" />
        </button>
      {/if}

      <button
        class="btn-ghost w-8 h-8 flex items-center justify-center cursor-pointer"
        title={isLight ? '切换深色主题' : '切换浅色主题'}
        onclick={() => app.toggleTheme()}
      >
        {#if isLight}
          <Moon class="w-4 h-4" />
        {:else}
          <Sun class="w-4 h-4" />
        {/if}
      </button>
    </div>
  </div>
</aside>
