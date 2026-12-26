<script lang="ts">
  import {
    Calendar,
    Check,
    ChevronDown,
    ChevronRight,
    Folder,
    Plus,
    Repeat,
    Tag,
    Timer,
    Trash2,
    X,
  } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import { taskPriority, taskSpanStr, taskTags } from '../lib/date';
  import type { RepeatExtra, RepeatRule, SubTask } from '../lib/types';
  import MiniCalendar from './MiniCalendar.svelte';
  import SelectMenu from './SelectMenu.svelte';

  let projectOptions = $derived([
    { value: '', label: '收集箱', subtitle: '未分类的临时待办', icon: 'inbox' as const },
    ...app.projects.map((p) => ({ value: p.id, label: p.name, dotColor: p.color })),
  ]);

  let title = $state('');
  let notes = $state('');
  let start = $state<string | null>(null);
  let due = $state<string | null>(null);
  let dueTime = $state<string | null>(null);
  let priority = $state<'' | '低' | '中' | '高'>('');
  let projectId = $state<string>('');
  let tags = $state<string[]>([]);
  let tagDraft = $state('');
  let subtasks = $state<SubTask[]>([]);
  let subtaskDraft = $state('');
  let repeatKind = $state<'none' | RepeatRule | 'yearly' | 'every_n'>('none');
  let repeatEveryN = $state(3);
  let extraFields = $state<Record<string, unknown>>({});

  let calOpen = $state(false);
  let showCustomFields = $state(false);
  let titleInputEl = $state<HTMLInputElement | null>(null);

  let drawer = $derived(app.taskDrawer);
  let editingTask = $derived(
    drawer?.mode === 'edit' ? app.tasks.find((t) => t.id === drawer.id) ?? null : null
  );
  let customFieldDefs = $derived(
    (app.data?.fields ?? []).filter((f) => f.source !== 'core' && f.kind !== 'formula')
  );

  // Sync draft when drawer target changes
  $effect(() => {
    const d = app.taskDrawer;
    calOpen = false;
    tagDraft = '';
    subtaskDraft = '';
    if (!d) return;

    if (d.mode === 'new') {
      title = '';
      notes = '';
      start = null;
      due = d.presetDate ?? null;
      dueTime = null;
      priority = '';
      projectId = d.presetProjectId ?? '';
      tags = [];
      subtasks = [];
      repeatKind = 'none';
      repeatEveryN = 3;
      extraFields = {};
      setTimeout(() => titleInputEl?.focus(), 20);
    } else {
      const t = app.tasks.find((x) => x.id === d.id);
      if (!t) return;
      title = t.title;
      notes = t.notes;
      const sp = taskSpanStr(t);
      if (sp) {
        start = sp[0] === sp[1] ? null : sp[0];
        due = sp[1];
      } else {
        start = null;
        due = null;
      }
      dueTime = t.due_time ?? null;
      priority = taskPriority(t);
      projectId = t.project_id ?? '';
      tags = [...taskTags(t)];
      subtasks = t.subtasks.map((s) => ({ ...s }));
      if (t.repeat_extra?.kind === 'yearly') {
        repeatKind = 'yearly';
      } else if (t.repeat_extra?.kind === 'every_n_days') {
        repeatKind = 'every_n';
        repeatEveryN = t.repeat_extra.days;
      } else if (t.repeat) {
        repeatKind = t.repeat;
      } else {
        repeatKind = 'none';
      }
      const ef: Record<string, unknown> = {};
      for (const def of customFieldDefs) {
        if (t.fields[def.key] !== undefined) ef[def.key] = t.fields[def.key];
      }
      extraFields = ef;
    }
  });

  let tagSuggestions = $derived.by(() => {
    const q = tagDraft.trim().toLowerCase();
    return app.allTags
      .filter((t) => !tags.includes(t) && (!q || t.toLowerCase().includes(q)))
      .slice(0, 6);
  });

  function addTag(raw?: string) {
    const clean = (raw ?? tagDraft).trim();
    if (clean && !tags.includes(clean)) {
      tags = [...tags, clean];
    }
    tagDraft = '';
  }

  function removeTag(tag: string) {
    tags = tags.filter((t) => t !== tag);
  }

  function addSubtask() {
    const clean = subtaskDraft.trim();
    if (!clean) return;
    subtasks = [...subtasks, { text: clean, done: false }];
    subtaskDraft = '';
  }

  function resolveRepeat(): { repeat: RepeatRule | null; repeat_extra: RepeatExtra | null } {
    if (repeatKind === 'none') return { repeat: null, repeat_extra: null };
    if (repeatKind === 'yearly') return { repeat: null, repeat_extra: { kind: 'yearly' } };
    if (repeatKind === 'every_n') {
      return { repeat: null, repeat_extra: { kind: 'every_n_days', days: Math.max(2, Number(repeatEveryN) || 2) } };
    }
    return { repeat: repeatKind, repeat_extra: null };
  }

  async function submit() {
    const cleanTitle = title.trim();
    if (!cleanTitle || !drawer) return;

    // Auto-flush uncommitted tag & subtask drafts so nothing is silently lost!
    const finalTags = [...tags];
    if (tagDraft.trim() && !finalTags.includes(tagDraft.trim())) {
      finalTags.push(tagDraft.trim());
    }
    const finalSubtasks = [...subtasks];
    if (subtaskDraft.trim()) {
      finalSubtasks.push({ text: subtaskDraft.trim(), done: false });
    }

    const { repeat, repeat_extra } = resolveRepeat();
    const input = {
      title: cleanTitle,
      notes,
      start,
      due,
      due_time: dueTime,
      priority: priority || null,
      tags: finalTags,
      project_id: projectId || null,
      repeat,
      repeat_extra,
      subtasks: finalSubtasks,
      extra_fields: customFieldDefs.length ? extraFields : undefined,
    };

    if (drawer.mode === 'new') {
      await app.createTask(input);
      app.showToast(`已创建任务「${cleanTitle}」`, true);
    } else {
      await app.updateTask(drawer.id, input);
      app.showToast('已保存修改', true);
    }
    app.taskDrawer = null;
  }

  function formatDateDisplay(): string {
    if (!due && !start) return '设置日期或提醒时间';
    const base = start && due && start !== due ? `${start} → ${due}` : (due ?? start ?? '');
    return dueTime ? `${base}  ${dueTime}` : base;
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (calOpen) {
        calOpen = false;
      } else {
        app.taskDrawer = null;
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !calOpen) {
      e.preventDefault();
      submit();
    }
  }
</script>

{#if drawer}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-40 flex items-end md:items-stretch justify-end anim-fade"
    style="background: rgba(0, 0, 0, 0.48); backdrop-filter: blur(2px);"
    onclick={() => {
      if (calOpen) calOpen = false;
      else app.taskDrawer = null;
    }}
    onkeydown={handleKeydown}
  >
    <div
      class="w-full md:max-w-[448px] h-[92dvh] md:h-full rounded-t-2xl md:rounded-none flex flex-col border-t md:border-t-0 md:border-l anim-sheet md:anim-drawer safe-bottom"
      style="background: var(--bg-elevated); border-color: var(--border-default); box-shadow: var(--shadow-lg);"
      onclick={(e) => {
        e.stopPropagation();
        if (calOpen) calOpen = false;
      }}
    >
      <div class="md:hidden w-10 h-1 rounded-full mx-auto mt-2.5 shrink-0" style="background: var(--border-strong);"></div>
      <!-- Top Bar -->
      <div class="flex items-center justify-between px-5 h-13 border-b shrink-0" style="border-color: var(--border-subtle);">
        <div class="flex items-center gap-2">
          <span class="text-[13px] font-semibold">
            {drawer.mode === 'new' ? '新建任务' : '任务详情'}
          </span>
          {#if editingTask && editingTask.focus_mins > 0}
            <span class="text-[11px] font-mono-num px-1.5 py-0.5 rounded" style="background: var(--accent-soft); color: var(--accent);">
              已专注 {editingTask.focus_mins}m
            </span>
          {/if}
        </div>
        <div class="flex items-center gap-1">
          {#if editingTask && !editingTask.done}
            <button
              type="button"
              class="btn-ghost h-7.5 px-2 text-[12px] flex items-center gap-1 cursor-pointer"
              title="对此任务开始专注"
              onclick={async () => {
                await app.startFocus('countdown', app.prefs?.focus_default_mins ?? 25, {
                  kind: 'task',
                  id: editingTask.id,
                  title: editingTask.title,
                });
                app.focusPopoverOpen = true;
              }}
            >
              <Timer class="w-3.5 h-3.5" /> 专注
            </button>
          {/if}
          <button type="button" class="btn-ghost w-7.5 h-7.5 flex items-center justify-center cursor-pointer" onclick={() => (app.taskDrawer = null)}>
            <X class="w-4 h-4" />
          </button>
        </div>
      </div>

      <!-- Scrollable Form Body -->
      <div class="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        <!-- Title -->
        <div>
          <input
            bind:this={titleInputEl}
            bind:value={title}
            type="text"
            enterkeyhint="done"
            placeholder="输入任务标题..."
            class="input-base w-full px-3 py-2.5 text-[15px] font-medium"
            onkeydown={(e) => {
              if (e.key === 'Enter' && !calOpen && drawer.mode === 'new') {
                e.preventDefault();
                submit();
              }
            }}
          />
        </div>

        <!-- Date & Time Picker -->
        <div class="relative">
          <div class="text-[12px] mb-1.5 font-medium" style="color: var(--text-secondary);">日期与提醒</div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="input-base flex-1 h-9 px-3 text-[13px] flex items-center justify-between cursor-pointer text-left"
              onclick={(e) => {
                e.stopPropagation();
                calOpen = !calOpen;
              }}
            >
              <span class="flex items-center gap-2 truncate" style="color: {due || start ? 'var(--text-primary)' : 'var(--text-muted)'};">
                <Calendar class="w-3.5 h-3.5 shrink-0" style="color: {due || start ? 'var(--accent)' : 'var(--text-muted)'};" />
                <span class="font-mono-num truncate">{formatDateDisplay()}</span>
              </span>
            </button>
            {#if due || start || dueTime}
              <button
                type="button"
                class="btn-ghost w-9 h-9 flex items-center justify-center cursor-pointer"
                title="清除日期"
                onclick={() => {
                  start = null;
                  due = null;
                  dueTime = null;
                }}
              >
                <X class="w-3.5 h-3.5" />
              </button>
            {/if}
          </div>

          {#if calOpen}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[2px] md:bg-transparent md:backdrop-blur-none md:p-0 md:block md:static"
              onclick={(e) => {
                e.stopPropagation();
                calOpen = false;
              }}
            >
              <div class="md:absolute md:left-0 md:top-[68px] z-50" onclick={(e) => e.stopPropagation()}>
                <MiniCalendar
                  {start}
                  {due}
                  {dueTime}
                  onChange={(val) => {
                    start = val.start;
                    due = val.due;
                    dueTime = val.dueTime;
                  }}
                  onClose={() => (calOpen = false)}
                />
              </div>
            </div>
          {/if}
        </div>

        <!-- Project & Priority Row -->
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <div class="text-[12px] mb-1.5 font-medium flex items-center gap-1" style="color: var(--text-secondary);">
              <Folder class="w-3 h-3" /> 清单分类
            </div>
            <SelectMenu
              value={projectId}
              options={projectOptions}
              title="选择清单分类"
              fullWidth
              onchange={(val) => (projectId = val)}
            />
          </div>

          <div>
            <div class="text-[12px] mb-1.5 font-medium" style="color: var(--text-secondary);">优先级</div>
            <div class="grid grid-cols-4 gap-1 p-0.5 rounded-lg" style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);">
              {#each [['', '无'], ['低', '低'], ['中', '中'], ['高', '高']] as [val, lbl]}
                {const active = $derived(priority === val)}
                <button
                  type="button"
                  class="h-7.5 rounded-md text-[12px] font-medium transition-colors cursor-pointer"
                  style="
                    background: {active ? (val === '高' ? 'var(--danger-soft)' : val === '中' ? 'var(--warning-soft)' : 'var(--bg-card)') : 'transparent'};
                    color: {active ? (val === '高' ? 'var(--danger)' : val === '中' ? 'var(--warning)' : 'var(--text-primary)') : 'var(--text-muted)'};
                  "
                  onclick={() => (priority = val as '' | '低' | '中' | '高')}
                >
                  {lbl}
                </button>
              {/each}
            </div>
          </div>
        </div>

        <!-- Repeat Rule -->
        <div>
          <div class="text-[12px] mb-1.5 font-medium flex items-center gap-1" style="color: var(--text-secondary);">
            <Repeat class="w-3 h-3" /> 重复周期
          </div>
          <div class="flex flex-wrap gap-1.5">
            {#each [['none', '不重复'], ['daily', '每天'], ['weekdays', '工作日'], ['weekly', '每周'], ['monthly', '每月'], ['yearly', '每年'], ['every_n', '每 N 天']] as [k, lbl]}
              {const active = $derived(repeatKind === k)}
              <button
                type="button"
                class="h-7.5 px-2.5 rounded-lg text-[12px] transition-colors cursor-pointer"
                style="
                  background: {active ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
                  color: {active ? 'var(--accent)' : 'var(--text-secondary)'};
                  border: 1px solid {active ? 'var(--accent-ring)' : 'var(--border-subtle)'};
                "
                onclick={() => (repeatKind = k as typeof repeatKind)}
              >
                {lbl}
              </button>
            {/each}
          </div>
          {#if repeatKind === 'every_n'}
            <div class="flex items-center gap-2 mt-2">
              <span class="text-[12px]" style="color: var(--text-secondary);">间隔天数：</span>
              <input type="number" min="2" max="365" bind:value={repeatEveryN} class="input-base w-20 h-8 px-2 text-[12.5px] font-mono-num" />
              <span class="text-[12px]" style="color: var(--text-muted);">天</span>
            </div>
          {/if}
        </div>

        <!-- Tags with autocomplete & explicit remove X -->
        <div>
          <div class="text-[12px] mb-1.5 font-medium flex items-center gap-1" style="color: var(--text-secondary);">
            <Tag class="w-3 h-3" /> 标签
          </div>
          <div class="flex flex-wrap gap-1.5 mb-2">
            {#each tags as tg (tg)}
              <span
                class="inline-flex items-center gap-1 h-6.5 pl-2.5 pr-1.5 rounded-md text-[12px]"
                style="background: var(--accent-soft); color: var(--accent); border: 1px solid var(--accent-ring);"
              >
                <span>{tg}</span>
                <button
                  type="button"
                  class="w-4 h-4 rounded flex items-center justify-center hover:bg-white/15 cursor-pointer"
                  title="移除标签"
                  onclick={() => removeTag(tg)}
                >
                  <X class="w-3 h-3" />
                </button>
              </span>
            {/each}
          </div>
          <div class="flex gap-1.5">
            <input
              type="text"
              enterkeyhint="done"
              bind:value={tagDraft}
              placeholder={app.isMobile ? '输入标签后点击添加...' : '输入标签后按回车添加...'}
              class="input-base flex-1 min-w-0 h-8.5 px-2.5 text-[12.5px]"
              onkeydown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTag();
                }
              }}
            />
            {#if tagDraft.trim() || app.isMobile}
              <button
                type="button"
                disabled={!tagDraft.trim()}
                class="btn-outline px-2.5 h-8.5 text-[12px] shrink-0 whitespace-nowrap cursor-pointer disabled:opacity-40"
                onclick={() => addTag()}
              >
                添加
              </button>
            {/if}
          </div>
          {#if tagSuggestions.length > 0}
            <div class="flex flex-wrap gap-1 mt-1.5">
              {#each tagSuggestions as sug}
                <button
                  type="button"
                  class="text-[11px] px-2 py-0.5 rounded-md cursor-pointer transition-colors"
                  style="background: var(--bg-subtle); color: var(--text-muted);"
                  onclick={() => addTag(sug)}
                >
                  + {sug}
                </button>
              {/each}
            </div>
          {/if}
        </div>

        <!-- Subtasks (available in BOTH new & edit modes!) -->
        <div>
          <div class="flex items-center justify-between mb-1.5">
            <span class="text-[12px] font-medium" style="color: var(--text-secondary);">
              子任务 {#if subtasks.length > 0}<span class="font-mono-num" style="color: var(--text-muted);">({subtasks.filter((s) => s.done).length}/{subtasks.length})</span>{/if}
            </span>
          </div>
          <div class="space-y-1.5 mb-2">
            {#each subtasks as sub, idx}
              <div class="flex items-center gap-2 px-2 py-1 rounded-lg" style="background: var(--bg-subtle);">
                <button
                  type="button"
                  class="w-4.5 h-4.5 rounded flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                  style="
                    background: {sub.done ? 'var(--accent)' : 'transparent'};
                    border: 1.5px solid {sub.done ? 'var(--accent)' : 'var(--border-strong)'};
                    color: var(--on-accent);
                  "
                  onclick={() => (subtasks[idx].done = !subtasks[idx].done)}
                >
                  {#if sub.done}<Check class="w-3 h-3" strokeWidth={2.6} />{/if}
                </button>
                <input
                  type="text"
                  bind:value={subtasks[idx].text}
                  class="flex-1 bg-transparent border-0 outline-none text-[13px]"
                  style="color: {sub.done ? 'var(--text-muted)' : 'var(--text-primary)'}; text-decoration: {sub.done ? 'line-through' : 'none'};"
                />
                <button
                  type="button"
                  class="btn-ghost w-6 h-6 flex items-center justify-center cursor-pointer"
                  onclick={() => (subtasks = subtasks.filter((_, i) => i !== idx))}
                >
                  <X class="w-3 h-3" />
                </button>
              </div>
            {/each}
          </div>
          <div class="flex gap-1.5">
            <input
              type="text"
              enterkeyhint="done"
              bind:value={subtaskDraft}
              placeholder={app.isMobile ? '添加一条子任务...' : '添加子任务，按回车...'}
              class="input-base flex-1 min-w-0 h-8.5 px-2.5 text-[12.5px]"
              onkeydown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addSubtask();
                }
              }}
            />
            <button type="button" class="btn-outline w-8.5 h-8.5 flex items-center justify-center shrink-0 cursor-pointer" onclick={addSubtask}>
              <Plus class="w-4 h-4" />
            </button>
          </div>
        </div>

        <!-- Notes -->
        <div>
          <div class="text-[12px] mb-1.5 font-medium" style="color: var(--text-secondary);">备注</div>
          <textarea
            bind:value={notes}
            rows="4"
            placeholder="写下补充说明、链接或要点..."
            class="input-base w-full p-3 text-[13px] resize-y min-h-[92px]"
          ></textarea>
        </div>

        <!-- Legacy Custom Fields (only shown if user's store.json contains custom fields) -->
        {#if customFieldDefs.length > 0}
          <div class="pt-2 border-t" style="border-color: var(--border-subtle);">
            <button
              type="button"
              class="flex items-center gap-1.5 text-[12px] font-medium cursor-pointer"
              style="color: var(--text-secondary);"
              onclick={() => (showCustomFields = !showCustomFields)}
            >
              {#if showCustomFields}<ChevronDown class="w-3.5 h-3.5" />{:else}<ChevronRight class="w-3.5 h-3.5" />{/if}
              <span>兼容的自定义字段 ({customFieldDefs.length})</span>
            </button>
            {#if showCustomFields}
              <div class="mt-2.5 space-y-2.5">
                {#each customFieldDefs as cf (cf.key)}
                  <div>
                    <div class="text-[11.5px] mb-1" style="color: var(--text-muted);">{cf.label}</div>
                    <input
                      type="text"
                      value={String(extraFields[cf.key] ?? '')}
                      oninput={(e) => (extraFields = { ...extraFields, [cf.key]: e.currentTarget.value })}
                      class="input-base w-full h-8 px-2.5 text-[12.5px]"
                    />
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {/if}
      </div>

      <!-- Pinned Footer -->
      <div class="flex items-center justify-between px-5 py-3 border-t shrink-0" style="border-color: var(--border-subtle); background: var(--bg-subtle);">
        {#if drawer.mode === 'edit' && editingTask}
          <button
            type="button"
            class="btn-ghost h-8.5 px-2.5 text-[12.5px] flex items-center gap-1.5 cursor-pointer"
            style="color: var(--danger);"
            onclick={() => app.deleteTask(editingTask.id)}
          >
            <Trash2 class="w-3.5 h-3.5" /> 删除
          </button>
        {:else}
          <span class="hidden md:inline text-[11.5px]" style="color: var(--text-muted);">Ctrl+Enter 快捷保存</span>
          <span class="md:hidden"></span>
        {/if}

        <div class="flex items-center gap-2">
          <button type="button" class="btn-outline h-8.5 px-3.5 text-[13px] cursor-pointer" onclick={() => (app.taskDrawer = null)}>
            取消
          </button>
          <button
            type="button"
            class="btn-primary h-8.5 px-4 text-[13px] cursor-pointer"
            disabled={!title.trim()}
            onclick={submit}
          >
            {drawer.mode === 'new' ? '创建任务' : '保存修改'}
          </button>
        </div>
      </div>
    </div>
  </div>
{/if}
