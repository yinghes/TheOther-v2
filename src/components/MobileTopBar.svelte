<script lang="ts">
  import {
    ChevronDown,
    FolderPlus,
    Inbox,
    Search,
    Settings,
    Timer,
    Undo2,
    X,
  } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import { updater } from '../lib/updater.svelte';
  import { formatDurationSecs } from '../lib/date';

  const PROJECT_COLORS = ['#7C6FF7', '#34D399', '#FBBF24', '#F87171', '#38BDF8', '#EC4899'];

  let projectSheetOpen = $state(false);
  let addingProj = $state(false);
  let newProjName = $state('');
  let newProjColor = $state(PROJECT_COLORS[0]);

  let focus = $derived(app.focus);
  let focusActive = $derived(focus?.phase === 'running' || focus?.phase === 'paused');
  let focusClock = $derived.by(() => {
    if (!focus) return '';
    return focus.mode === 'stopwatch'
      ? formatDurationSecs(focus.elapsed_secs)
      : formatDurationSecs(focus.remaining_secs);
  });

  let activeProjectLabel = $derived.by(() => {
    if (app.selectedProjectId === 'inbox') return '收集箱';
    if (app.selectedProjectId) {
      return app.projects.find((p) => p.id === app.selectedProjectId)?.name ?? '全部清单';
    }
    return '全部任务';
  });

  async function submitProject() {
    const clean = newProjName.trim();
    if (!clean) return;
    await app.createProject(clean, newProjColor);
    newProjName = '';
    addingProj = false;
  }
</script>

<!-- Mobile Top App Bar (visible only < 768px) -->
<header
  class="md:hidden shrink-0 border-b safe-top"
  style="background: var(--bg-sidebar); border-color: var(--border-subtle);"
>
  <div class="h-12 px-3 flex items-center justify-between gap-2">
    <div class="flex items-center gap-2 min-w-0">
      <div
        class="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
        style="background: var(--accent-soft); color: var(--accent); border: 1px solid var(--accent-ring);"
      >
        <svg viewBox="0 0 24 24" class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
          <path d="M5 19L11.2 5.2a.9.9 0 0 1 1.6 0L19 19" />
          <path d="M7.8 14h8.4" />
          <path d="M4.5 18.5L19.5 5.5" stroke="var(--accent)" stroke-width="2.3" />
        </svg>
      </div>

      {#if app.page === 'list' || app.page === 'board'}
        <button
          type="button"
          class="flex items-center gap-1 h-8 px-2 rounded-lg text-[14px] font-semibold truncate cursor-pointer"
          style="background: var(--bg-subtle); color: var(--text-primary);"
          onclick={() => (projectSheetOpen = true)}
        >
          <span class="truncate">{activeProjectLabel}</span>
          <ChevronDown class="w-3.5 h-3.5 shrink-0" style="color: var(--text-muted);" />
        </button>
      {:else}
        <span class="text-[14.5px] font-semibold tracking-tight truncate">The Other</span>
      {/if}
    </div>

    <div class="flex items-center gap-1 shrink-0">
      {#if focusActive}
        <button
          type="button"
          class="h-8 px-2.5 rounded-lg text-[12px] font-mono-num font-semibold flex items-center gap-1.5 cursor-pointer"
          style="
            background: {focus?.phase === 'paused' ? 'var(--warning-soft)' : 'var(--accent-soft)'};
            color: {focus?.phase === 'paused' ? 'var(--warning)' : 'var(--accent)'};
          "
          onclick={() => (app.focusPopoverOpen = !app.focusPopoverOpen)}
        >
          <Timer class="w-3.5 h-3.5" />
          <span>{focusClock}</span>
        </button>
      {:else}
        <button
          type="button"
          class="btn-ghost w-8.5 h-8.5 flex items-center justify-center cursor-pointer"
          aria-label="专注计时"
          onclick={() => (app.focusPopoverOpen = !app.focusPopoverOpen)}
        >
          <Timer class="w-4 h-4" />
        </button>
      {/if}

      {#if app.payload?.history.can_undo}
        <button
          type="button"
          class="btn-ghost w-8.5 h-8.5 flex items-center justify-center cursor-pointer"
          aria-label="撤销"
          onclick={() => app.undo()}
        >
          <Undo2 class="w-4 h-4" />
        </button>
      {/if}

      <button
        type="button"
        class="btn-ghost w-8.5 h-8.5 flex items-center justify-center cursor-pointer"
        aria-label="搜索或命令"
        onclick={() => (app.paletteOpen = true)}
      >
        <Search class="w-4 h-4" />
      </button>

      <button
        type="button"
        class="relative btn-ghost w-8.5 h-8.5 flex items-center justify-center cursor-pointer"
        style={app.page === 'settings' ? 'background: var(--accent-soft); color: var(--accent);' : ''}
        aria-label="设置与数据"
        onclick={() => app.setPage('settings')}
      >
        <Settings class="w-4 h-4" />
        {#if updater.hasUpdate}
          <span class="absolute top-1.5 right-1.5 w-2 h-2 rounded-full" style="background: var(--success);"></span>
        {/if}
      </button>
    </div>
  </div>
</header>

<!-- Mobile Bottom Tab Bar (pinned outside main scroll in App.svelte) -->
<!-- Rendered via snippet / separate prop? No: we place MobileBottomNav directly inside App.svelte or export a slot. Wait: cleaner to render bottom bar in a dedicated fixed-free flex footer! -->

<!-- Project Switcher Bottom Sheet -->
{#if projectSheetOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50 flex items-end md:hidden anim-fade"
    style="background: rgba(0, 0, 0, 0.5);"
    onclick={() => (projectSheetOpen = false)}
  >
    <div
      class="w-full rounded-t-2xl border-t p-4 space-y-3 safe-bottom anim-sheet"
      style="background: var(--bg-elevated); border-color: var(--border-default);"
      onclick={(e) => e.stopPropagation()}
    >
      <div class="w-10 h-1 rounded-full mx-auto mb-1" style="background: var(--border-strong);"></div>
      <div class="flex items-center justify-between">
        <span class="text-[14px] font-semibold">切换清单分类</span>
        <div class="flex items-center gap-1">
          <button
            type="button"
            class="btn-ghost h-8 px-2 text-[12px] flex items-center gap-1 cursor-pointer"
            onclick={() => (addingProj = !addingProj)}
          >
            <FolderPlus class="w-3.5 h-3.5" /> 新建
          </button>
          <button type="button" class="btn-ghost w-8 h-8 flex items-center justify-center cursor-pointer" onclick={() => (projectSheetOpen = false)}>
            <X class="w-4 h-4" />
          </button>
        </div>
      </div>

      {#if addingProj}
        <div class="p-3 rounded-xl space-y-2.5" style="background: var(--bg-card); border: 1px solid var(--border-default);">
          <input
            type="text"
            bind:value={newProjName}
            placeholder="输入新清单名称..."
            class="input-base w-full h-9 px-3 text-[13.5px]"
            onkeydown={(e) => e.key === 'Enter' && submitProject()}
          />
          <div class="flex items-center justify-between">
            <div class="flex gap-2">
              {#each PROJECT_COLORS as c}
                <button
                  type="button"
                  class="w-5 h-5 rounded-full cursor-pointer"
                  style="background: {c}; outline: {newProjColor === c ? '2px solid var(--text-primary)' : 'none'}; outline-offset: 2px;"
                  onclick={() => (newProjColor = c)}
                  aria-label="选择颜色"
                ></button>
              {/each}
            </div>
            <button type="button" class="btn-primary h-8 px-3.5 text-[12.5px] cursor-pointer" onclick={submitProject}>创建</button>
          </div>
        </div>
      {/if}

      <div class="space-y-1 max-h-[50vh] overflow-y-auto">
        <button
          type="button"
          class="w-full h-11 px-3 rounded-xl flex items-center justify-between text-[14px] cursor-pointer"
          style="background: {app.selectedProjectId === null ? 'var(--accent-soft)' : 'transparent'}; color: {app.selectedProjectId === null ? 'var(--accent)' : 'var(--text-primary)'};"
          onclick={() => {
            app.selectedProjectId = null;
            projectSheetOpen = false;
          }}
        >
          <span>全部任务</span>
          <span class="text-[12px] font-mono-num" style="color: var(--text-muted);">{app.tasks.filter((t) => !t.done).length}</span>
        </button>

        <button
          type="button"
          class="w-full h-11 px-3 rounded-xl flex items-center justify-between text-[14px] cursor-pointer"
          style="background: {app.selectedProjectId === 'inbox' ? 'var(--accent-soft)' : 'transparent'}; color: {app.selectedProjectId === 'inbox' ? 'var(--accent)' : 'var(--text-primary)'};"
          onclick={() => {
            app.selectedProjectId = 'inbox';
            projectSheetOpen = false;
          }}
        >
          <span class="flex items-center gap-2.5"><Inbox class="w-4 h-4" /> 收集箱</span>
          <span class="text-[12px] font-mono-num" style="color: var(--text-muted);">{app.tasks.filter((t) => !t.done && !t.project_id).length}</span>
        </button>

        {#each app.projects as p (p.id)}
          <button
            type="button"
            class="w-full h-11 px-3 rounded-xl flex items-center justify-between text-[14px] cursor-pointer"
            style="background: {app.selectedProjectId === p.id ? 'var(--accent-soft)' : 'transparent'}; color: {app.selectedProjectId === p.id ? 'var(--accent)' : 'var(--text-primary)'};"
            onclick={() => {
              app.selectedProjectId = p.id;
              projectSheetOpen = false;
            }}
          >
            <span class="flex items-center gap-2.5">
              <span class="w-2.5 h-2.5 rounded-full" style="background: {p.color};"></span>
              <span>{p.name}</span>
            </span>
            <span class="text-[12px] font-mono-num" style="color: var(--text-muted);">{app.tasks.filter((t) => !t.done && t.project_id === p.id).length}</span>
          </button>
        {/each}
      </div>
    </div>
  </div>
{/if}
