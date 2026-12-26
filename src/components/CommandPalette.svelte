<script lang="ts">
  import {
    Calendar,
    CheckCircle2,
    Columns3,
    Download,
    ListTodo,
    Moon,
    Plus,
    Redo2,
    RefreshCw,
    Search,
    Settings,
    Sun,
    Timer,
    Trash2,
    TrendingUp,
    Undo2,
    X,
  } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import { updater } from '../lib/updater.svelte';
  import { api } from '../lib/api';
  import { matchQuery, preloadPinyin } from '../lib/search';
  import { habitHit, humanTaskSpan } from '../lib/date';
  import type { PageId } from '../lib/types';

  interface PaletteItem {
    id: string;
    label: string;
    subtitle?: string;
    group: string;
    badge?: string;
    shortcut?: string;
    danger?: boolean;
    aliases?: string;
    icon: typeof Search;
    run: () => void | Promise<void>;
  }

  let query = $state('');
  let selectedIdx = $state(0);
  let armedId = $state<string | null>(null);
  let pinyinTick = $state(0);
  let inputEl = $state<HTMLInputElement | null>(null);

  const todayKey = $derived(app.todayKey);

  $effect(() => {
    if (app.paletteOpen) {
      query = '';
      selectedIdx = 0;
      armedId = null;
      preloadPinyin().then(() => {
        pinyinTick += 1;
      });
      setTimeout(() => inputEl?.focus(), 10);
    }
  });

  let allItems = $derived.by((): PaletteItem[] => {
    const items: PaletteItem[] = [
      {
        id: 'new-task',
        label: '新建待办任务',
        group: '快捷操作',
        shortcut: 'N',
        aliases: 'new task add todo xinjian renwu',
        icon: Plus,
        run: () => {
          app.paletteOpen = false;
          app.taskDrawer = { mode: 'new' };
        },
      },
      {
        id: 'new-habit',
        label: '新建打卡习惯',
        group: '快捷操作',
        aliases: 'new habit add checkin xinjian xiguan',
        icon: Plus,
        run: () => {
          app.paletteOpen = false;
          app.habitDrawer = { mode: 'new' };
        },
      },
      {
        id: 'focus-start',
        label: `开始 ${app.prefs?.focus_default_mins ?? 25} 分钟自由专注`,
        group: '专注与系统',
        aliases: 'focus pomodoro timer zhuanzhu fanqie',
        icon: Timer,
        run: async () => {
          app.paletteOpen = false;
          await app.startFocus('countdown', app.prefs?.focus_default_mins ?? 25, {
            kind: 'free',
            id: null,
            title: '自由专注',
          });
        },
      },
      {
        id: 'toggle-theme',
        label: app.prefs?.theme_mode === 'light' ? '切换到深色模式' : '切换到浅色模式',
        group: '专注与系统',
        aliases: 'dark light theme zhuti shense qianse',
        icon: app.prefs?.theme_mode === 'light' ? Moon : Sun,
        run: async () => {
          app.paletteOpen = false;
          await app.toggleTheme();
        },
      },
      {
        id: 'check-update',
        label: '检查应用更新 (GitHub)',
        subtitle: `当前版本 v${updater.currentVersion}`,
        group: '专注与系统',
        aliases: 'update check version github release gengxin banben',
        icon: RefreshCw,
        run: async () => {
          app.paletteOpen = false;
          await updater.checkForUpdate(false);
        },
      },
      {
        id: 'export-json',
        label: '导出完整 JSON 备份',
        group: '专注与系统',
        aliases: 'export json backup daochu beifen',
        icon: Download,
        run: async () => {
          app.paletteOpen = false;
          try {
            const p = await api.exportData('json');
            app.showToast(`已导出到 ${p}`, false, 'success');
          } catch (e) {
            app.showToast(String(e), false, 'error');
          }
        },
      },
    ];

    if (app.payload?.history.can_undo) {
      items.push({
        id: 'undo',
        label: `撤销：${app.payload.history.undo_label ?? '上一步'}`,
        group: '快捷操作',
        shortcut: 'Ctrl Z',
        aliases: 'undo chexiao',
        icon: Undo2,
        run: async () => {
          app.paletteOpen = false;
          await app.undo();
        },
      });
    }
    if (app.payload?.history.can_redo) {
      items.push({
        id: 'redo',
        label: `重做：${app.payload.history.redo_label ?? '上一步'}`,
        group: '快捷操作',
        shortcut: 'Ctrl Y',
        aliases: 'redo chongzuo',
        icon: Redo2,
        run: async () => {
          app.paletteOpen = false;
          await app.redo();
        },
      });
    }

    const pages: Array<{ id: PageId; label: string; key: string; aliases: string; icon: typeof Search }> = [
      { id: 'checkin', label: '前往：打卡', key: '1', aliases: 'checkin habit daka xiguan', icon: CheckCircle2 },
      { id: 'records', label: '前往：记录与统计', key: '2', aliases: 'records stats heatmap jilu tongji', icon: TrendingUp },
      { id: 'list', label: '前往：待办清单', key: '3', aliases: 'list tasks todo qingdan renwu', icon: ListTodo },
      { id: 'board', label: '前往：时间看板', key: '4', aliases: 'board kanban kanban', icon: Columns3 },
      { id: 'calendar', label: '前往：日程日历', key: '5', aliases: 'calendar month week rili', icon: Calendar },
      { id: 'settings', label: '前往：设置与数据', key: ',', aliases: 'settings preferences export import shezhi', icon: Settings },
    ];
    for (const p of pages) {
      items.push({
        id: `nav-${p.id}`,
        label: p.label,
        group: '视图导航',
        shortcut: p.key,
        aliases: p.aliases,
        icon: p.icon,
        run: async () => {
          app.paletteOpen = false;
          await app.setPage(p.id);
        },
      });
    }

    // Active habits for instant check-in
    for (const h of app.habits.filter((x) => !x.archived)) {
      const done = habitHit(h, todayKey);
      items.push({
        id: `habit-${h.id}`,
        label: h.name,
        subtitle: done
          ? app.isMobile
            ? '今日已完成，点击取消打卡'
            : '今日已完成，回车取消或查看'
          : app.isMobile
            ? '点击立即打卡'
            : '回车立即打卡',
        group: '今日打卡',
        badge: done ? '已打卡' : '待打卡',
        aliases: `habit checkin daka ${h.name}`,
        icon: CheckCircle2,
        run: async () => {
          app.paletteOpen = false;
          if (h.daily_target > 1) {
            await app.stepHabitCount(h.id, todayKey, 1);
          } else {
            await app.toggleHabitDay(h.id, todayKey);
          }
          app.showToast(done ? `已取消今日「${h.name}」` : `已打卡「${h.name}」`, true);
        },
      });
    }

    // Tasks (all searchable, scored & capped cleanly to top 12 in filtered list)
    for (const t of app.tasks) {
      const span = humanTaskSpan(t);
      items.push({
        id: `task-${t.id}`,
        label: t.title,
        subtitle: t.notes ? t.notes.slice(0, 48) : undefined,
        group: '待办任务',
        badge: t.done ? '已完成' : span || undefined,
        aliases: `task ${t.title} ${t.notes}`,
        icon: ListTodo,
        run: () => {
          app.paletteOpen = false;
          app.taskDrawer = { mode: 'edit', id: t.id };
        },
      });
    }

    const completedCount = app.tasks.filter((t) => t.done).length;
    if (completedCount > 0) {
      items.push({
        id: 'clear-done',
        label: `清除全部已完成任务（${completedCount} 条）`,
        group: '危险操作',
        danger: true,
        aliases: 'clear completed delete qingchu yiwancheng',
        icon: Trash2,
        run: async () => {
          app.paletteOpen = false;
          await app.clearCompletedTasks();
        },
      });
    }

    return items;
  });

  let filtered = $derived.by(() => {
    void pinyinTick;
    const q = query.trim();
    if (!q) {
      // Show top curated overview when query is empty
      const navAndQuick = allItems.filter(
        (i) => i.group === '快捷操作' || i.group === '视图导航' || i.group === '今日打卡'
      );
      return navAndQuick.slice(0, 14);
    }

    const scored = allItems
      .map((item) => ({
        item,
        score: matchQuery(q, item.label, item.subtitle, item.aliases, item.group),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 14)
      .map((x) => x.item);

    // Always append quick-capture fallback so user can create a task even if other items matched!
    scored.push({
      id: 'quick-capture',
      label: `新建任务「${q}」`,
      subtitle: '直接添加到当前清单',
      group: '快速创建',
      icon: Plus,
      run: async () => {
        app.paletteOpen = false;
        await app.createTask({
          title: q,
          project_id:
            app.selectedProjectId && app.selectedProjectId !== 'inbox'
              ? app.selectedProjectId
              : null,
        });
        app.showToast(`已新建任务「${q}」`, true);
      },
    });

    return scored;
  });

  $effect(() => {
    // Clamp selected index when list shrinks
    if (selectedIdx >= filtered.length) {
      selectedIdx = Math.max(0, filtered.length - 1);
    }
  });

  function executeItem(item: PaletteItem) {
    if (item.danger && armedId !== item.id) {
      armedId = item.id;
      return;
    }
    armedId = null;
    item.run();
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      app.paletteOpen = false;
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      armedId = null;
      selectedIdx = filtered.length ? (selectedIdx + 1) % filtered.length : 0;
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      armedId = null;
      selectedIdx = filtered.length ? (selectedIdx - 1 + filtered.length) % filtered.length : 0;
      return;
    }
    if (e.key === 'Enter' && filtered[selectedIdx]) {
      e.preventDefault();
      executeItem(filtered[selectedIdx]);
    }
  }
</script>

{#if app.paletteOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50 flex items-start justify-center pt-4 sm:pt-[12vh] px-3 sm:px-4 anim-fade"
    style="background: rgba(0, 0, 0, 0.56); backdrop-filter: blur(4px);"
    onclick={() => (app.paletteOpen = false)}
  >
    <div
      class="surface-modal w-full max-w-[580px] overflow-hidden anim-pop"
      onclick={(e) => e.stopPropagation()}
    >
      <!-- Search Input -->
      <div class="flex items-center gap-2.5 sm:gap-3 px-3.5 sm:px-4 h-12 border-b" style="border-color: var(--border-subtle);">
        <Search class="w-4 h-4 shrink-0" style="color: var(--text-muted);" />
        <input
          bind:this={inputEl}
          bind:value={query}
          type="text"
          enterkeyhint="search"
          placeholder={app.isMobile ? '搜索任务、习惯或命令（支持拼音）...' : '搜索任务、习惯、视图或命令（支持拼音首字母，如 dk / qd）...'}
          class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[14px]"
          style="color: var(--text-primary);"
          onkeydown={onKeydown}
        />
        {#if app.isMobile}
          <button
            type="button"
            class="btn-ghost w-7.5 h-7.5 flex items-center justify-center shrink-0 cursor-pointer"
            aria-label="关闭搜索"
            onclick={() => (app.paletteOpen = false)}
          >
            <X class="w-4 h-4" />
          </button>
        {:else}
          <span class="kbd-chip">Esc</span>
        {/if}
      </div>

      <!-- Results List -->
      <div class="max-h-[58dvh] md:max-h-[380px] overflow-y-auto p-1.5">
        {#each filtered as item, idx (item.id)}
          {const Icon = $derived(item.icon)}
          {const active = $derived(idx === selectedIdx)}
          {const armed = $derived(armedId === item.id)}
          <button
            type="button"
            class="w-full flex items-center justify-between gap-3 px-3 py-2.5 md:py-2 rounded-lg text-left transition-colors cursor-pointer"
            style="
              background: {active && !app.isMobile ? (item.danger ? 'var(--danger-soft)' : 'var(--bg-hover)') : armed ? 'var(--danger-soft)' : 'transparent'};
              color: {item.danger ? 'var(--danger)' : 'var(--text-primary)'};
            "
            onmouseenter={() => {
              if (!app.isMobile) selectedIdx = idx;
            }}
            onclick={() => executeItem(item)}
          >
            <div class="flex items-center gap-2.5 min-w-0 flex-1">
              <Icon
                class="w-4 h-4 shrink-0"
                style="color: {item.danger ? 'var(--danger)' : active && !app.isMobile ? 'var(--accent)' : 'var(--text-muted)'};"
              />
              <div class="min-w-0 flex-1">
                <div class="text-[13.5px] font-medium truncate">
                  {armed
                    ? app.isMobile
                      ? `再次点击以确认：${item.label}`
                      : `再次回车或点击以确认：${item.label}`
                    : item.label}
                </div>
                {#if item.subtitle && !armed}
                  <div class="text-[11.5px] truncate" style="color: var(--text-muted);">{item.subtitle}</div>
                {/if}
              </div>
            </div>

            <div class="flex items-center gap-2 shrink-0">
              {#if item.badge}
                <span
                  class="text-[11px] px-1.5 py-0.5 rounded-md"
                  style="background: var(--bg-subtle); color: var(--text-secondary);"
                >
                  {item.badge}
                </span>
              {/if}
              {#if item.shortcut && !app.isMobile}
                <span class="kbd-chip">{item.shortcut}</span>
              {/if}
              <span class="text-[11px] min-w-[44px] text-right" style="color: var(--text-muted);">
                {item.group}
              </span>
            </div>
          </button>
        {/each}
      </div>

      <!-- Footer hints -->
      <div
        class="flex items-center justify-between px-4 h-9 text-[11.5px] border-t"
        style="border-color: var(--border-subtle); color: var(--text-muted); background: var(--bg-subtle);"
      >
        {#if app.isMobile}
          <span>支持中文 / 拼音首字母快速搜索与新建</span>
        {:else}
          <span class="flex items-center gap-3">
            <span><span class="kbd-chip mr-1">↑↓</span>选择</span>
            <span><span class="kbd-chip mr-1">↵</span>执行</span>
          </span>
          <span>支持中文 / 拼音 / 英文别名</span>
        {/if}
      </div>
    </div>
  </div>
{/if}
