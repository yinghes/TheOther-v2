<script lang="ts">
  import { onMount } from 'svelte';
  import { AlertTriangle, Coffee, CheckCircle2, Sparkles, X } from '@lucide/svelte';
  import { app } from './lib/store.svelte';
  import { updater } from './lib/updater.svelte';
  import { api, isCapacitorNative } from './lib/api';
  import Sidebar from './components/Sidebar.svelte';
  import MobileTopBar from './components/MobileTopBar.svelte';
  import MobileBottomBar from './components/MobileBottomBar.svelte';
  import CommandPalette from './components/CommandPalette.svelte';
  import FocusPopover from './components/FocusPopover.svelte';
  import TaskDrawer from './components/TaskDrawer.svelte';
  import HabitDrawer from './components/HabitDrawer.svelte';
  import ContextMenu from './components/ContextMenu.svelte';
  import ToastBar from './components/ToastBar.svelte';
  import UpdateModal from './components/UpdateModal.svelte';
  import CheckinView from './views/CheckinView.svelte';
  import RecordsView from './views/RecordsView.svelte';
  import ListView from './views/ListView.svelte';
  import BoardView from './views/BoardView.svelte';
  import CalendarView from './views/CalendarView.svelte';
  import SettingsView from './views/SettingsView.svelte';

  let calViewRef = $state<{ shiftPeriod: (d: number) => void; jumpToday: () => void } | null>(null);

  onMount(() => {
    app.init();
    updater.initAutoCheck();

    // Listen to OS color-scheme changes when theme_mode === 'system'
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onMq = () => {
      if (app.prefs?.theme_mode === 'system') app.syncDomTheme(app.prefs);
    };
    mq.addEventListener('change', onMq);

    const onKeydown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      // Global Ctrl+K Command Palette (works even inside inputs)
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        app.paletteOpen = !app.paletteOpen;
        return;
      }

      // Global Undo / Redo (when not typing inside text fields)
      if ((e.ctrlKey || e.metaKey) && !inInput) {
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault();
          if (app.payload?.history.can_undo) app.undo();
          return;
        }
        if (k === 'y' || (k === 'z' && e.shiftKey)) {
          e.preventDefault();
          if (app.payload?.history.can_redo) app.redo();
          return;
        }
      }

      // Escape closes top overlay cleanly (single layer at a time!)
      if (e.key === 'Escape') {
        if (updater.modalOpen && updater.status !== 'downloading' && updater.status !== 'installing') {
          updater.modalOpen = false;
          e.preventDefault();
          return;
        }
        if (app.closeAllOverlays()) {
          e.preventDefault();
          return;
        }
      }

      if (inInput || app.paletteOpen || app.taskDrawer || app.habitDrawer) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      // View shortcuts 1..5, Settings ','
      if (e.key === '1') { app.setPage('checkin'); return; }
      if (e.key === '2') { app.setPage('records'); return; }
      if (e.key === '3') { app.setPage('list'); return; }
      if (e.key === '4') { app.setPage('board'); return; }
      if (e.key === '5') { app.setPage('calendar'); return; }
      if (e.key === ',') { app.setPage('settings'); return; }

      // N = New item for current view
      if (e.key.toLowerCase() === 'n') {
        e.preventDefault();
        app.openNewForCurrentPage();
        return;
      }

      // '/' = open command palette search
      if (e.key === '/') {
        e.preventDefault();
        app.paletteOpen = true;
        return;
      }

      // Calendar period navigation (works in BOTH Month & Week views!)
      if (app.page === 'calendar' && calViewRef) {
        if (e.key === 'ArrowLeft') { e.preventDefault(); calViewRef.shiftPeriod(-1); return; }
        if (e.key === 'ArrowRight') { e.preventDefault(); calViewRef.shiftPeriod(1); return; }
        if (e.key.toLowerCase() === 't') { e.preventDefault(); calViewRef.jumpToday(); return; }
      }
    };

    window.addEventListener('keydown', onKeydown);

    // Handle Android hardware Back button gracefully
    let removeBackListener: (() => void) | null = null;
    if (isCapacitorNative()) {
      import('@capacitor/app')
        .then(({ App }) =>
          App.addListener('backButton', ({ canGoBack }) => {
            if (updater.modalOpen) {
              if (updater.status !== 'downloading' && updater.status !== 'installing') {
                updater.modalOpen = false;
              }
              return;
            }
            if (app.closeAllOverlays()) return;
            if (app.page !== 'checkin') {
              app.setPage('checkin');
              return;
            }
            if (canGoBack) window.history.back();
            else App.exitApp();
          })
        )
        .then((handle) => {
          removeBackListener = () => handle.remove();
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('keydown', onKeydown);
      mq.removeEventListener('change', onMq);
      removeBackListener?.();
    };
  });

  let loadBanner = $derived.by(() => {
    const ls = app.payload?.load_state;
    if (!ls || ls.kind === 'loaded' || ls.kind === 'fresh') return null;
    if (ls.kind === 'restored') return { tone: 'warning', text: ls.detail };
    if (ls.kind === 'corrupt') return { tone: 'danger', text: ls.detail };
    if (ls.kind === 'newer') {
      return {
        tone: 'danger',
        text: `存档版本 (${ls.found}) 高于当前程序支持的版本 (${ls.supported})，已进入只读保护`,
      };
    }
    return null;
  });
</script>

<div class="flex h-full w-full overflow-hidden" style="background: var(--bg-canvas); color: var(--text-primary);">
  {#if !app.loaded}
    <div class="flex-1 flex items-center justify-center text-[13px]" style="color: var(--text-muted);">
      正在加载 The Other...
    </div>
  {:else}
    <Sidebar />

    <main class="flex-1 flex flex-col min-w-0 h-full overflow-hidden relative">
      <MobileTopBar />
      <!-- Persistence Error Banner (Never hide disk/storage write failures!) -->
      {#if app.payload?.last_error}
        <div
          class="px-4 md:px-5 py-2 text-[12.5px] flex items-center justify-between gap-3 border-b shrink-0 anim-fade"
          style="background: var(--danger-soft); color: var(--danger); border-color: var(--border-subtle);"
        >
          <span class="flex items-center gap-2 min-w-0">
            <AlertTriangle class="w-4 h-4 shrink-0" />
            <span class="break-words">存储异常：{app.payload.last_error}</span>
          </span>
        </div>
      {/if}

      <!-- Data safety banner (Restored / Corrupt / Newer) -->
      {#if loadBanner}
        <div
          class="px-4 md:px-5 py-2 text-[12.5px] flex items-center justify-between gap-3 border-b shrink-0"
          style="
            background: {loadBanner.tone === 'danger' ? 'var(--danger-soft)' : 'var(--warning-soft)'};
            color: {loadBanner.tone === 'danger' ? 'var(--danger)' : 'var(--warning)'};
            border-color: var(--border-subtle);
          "
        >
          <span class="flex items-center gap-2">
            <AlertTriangle class="w-4 h-4 shrink-0" />
            <span>{loadBanner.text}</span>
          </span>
          <button
            type="button"
            class="btn-ghost w-6 h-6 flex items-center justify-center cursor-pointer"
            onclick={async () => {
              const s = await api.dismissLoadBanner();
              app.applyFullState(s, false);
            }}
          >
            <X class="w-3.5 h-3.5" />
          </button>
        </div>
      {/if}

      <!-- New Release Available Banner (subtle & dismissible) -->
      {#if updater.showUpdateBanner && updater.latest}
        <div
          class="px-4 md:px-5 py-2 text-[12.5px] flex items-center justify-between gap-2.5 border-b shrink-0 anim-fade"
          style="background: var(--accent-soft); color: var(--text-primary); border-color: var(--accent-ring);"
        >
          <span class="flex items-center gap-2 min-w-0">
            <Sparkles class="w-3.5 h-3.5 shrink-0" style="color: var(--accent);" />
            <span class="truncate">
              发现新版本 <strong class="font-mono-num" style="color: var(--accent);">v{updater.latest.version}</strong>
            </span>
          </span>
          <div class="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              class="btn-primary h-6.5 px-2.5 text-[11.5px] cursor-pointer whitespace-nowrap"
              onclick={() => (updater.modalOpen = true)}
            >
              查看更新
            </button>
            <button
              type="button"
              class="btn-ghost w-6 h-6 flex items-center justify-center cursor-pointer"
              aria-label="稍后提醒"
              onclick={() => (updater.bannerDismissed = true)}
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      {/if}

      <!-- Post-Focus Completion Action Strip -->
      {#if app.focusCompletedBanner}
        {const sess = $derived(app.focusCompletedBanner.session)}
        <div
          class="px-4 md:px-5 py-2.5 text-[12.5px] md:text-[13px] flex flex-wrap items-center justify-between gap-2.5 border-b shrink-0 anim-fade"
          style="background: var(--success-soft); color: var(--success); border-color: rgba(52, 211, 153, 0.25);"
        >
          <span class="flex items-center gap-2 font-medium">
            <CheckCircle2 class="w-4 h-4 shrink-0" />
            <span>
              {sess.mode === 'break'
                ? '短休结束，准备开启下一轮专注！'
                : `已完成 ${sess.duration_mins} 分钟专注「${sess.target_title}」${app.focusCompletedBanner.auto_checked_habit ? '（已自动打卡）' : ''}`}
            </span>
          </span>
          <div class="flex items-center gap-2 shrink-0">
            {#if sess.mode !== 'break'}
              <button
                type="button"
                class="h-7 px-2.5 rounded-md text-[12px] font-medium flex items-center gap-1 cursor-pointer"
                style="background: var(--bg-card); color: var(--text-primary); border: 1px solid var(--border-default);"
                onclick={() =>
                  app.startFocus('break', 5, { kind: 'free', id: null, title: '短休' })}
              >
                <Coffee class="w-3.5 h-3.5" /> 短休 5 分钟
              </button>
              {#if sess.target_kind === 'task' && sess.target_id != null}
                <button
                  type="button"
                  class="btn-primary h-7 px-2.5 text-[12px] cursor-pointer"
                  onclick={async () => {
                    if (sess.target_id != null) await app.toggleTask(sess.target_id);
                    await app.dismissFocusFinished();
                  }}
                >
                  标记任务完成
                </button>
              {/if}
            {/if}
            <button
              type="button"
              class="btn-ghost w-6 h-6 flex items-center justify-center cursor-pointer"
              onclick={() => app.dismissFocusFinished()}
            >
              <X class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      {/if}

      <!-- Active View -->
      <div class="flex-1 min-h-0 overflow-hidden">
        {#if app.page === 'checkin'}
          <CheckinView />
        {:else if app.page === 'records'}
          <RecordsView />
        {:else if app.page === 'list'}
          <ListView />
        {:else if app.page === 'board'}
          <BoardView />
        {:else if app.page === 'calendar'}
          <CalendarView bind:this={calViewRef} />
        {:else if app.page === 'settings'}
          <SettingsView />
        {/if}
      </div>

      <MobileBottomBar />
    </main>

    <!-- Overlays -->
    <CommandPalette />
    <FocusPopover />
    <TaskDrawer />
    <HabitDrawer />
    <ContextMenu />
    <UpdateModal />
    <ToastBar />
  {/if}
</div>
