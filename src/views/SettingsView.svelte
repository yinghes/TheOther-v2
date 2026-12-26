<script lang="ts">
  import {
    Bell,
    CheckCircle2,
    Database,
    Download,
    ExternalLink,
    FolderOpen,
    Keyboard,
    Loader2,
    Monitor,
    Moon,
    Palette,
    RefreshCw,
    Sparkles,
    Sun,
    Timer,
    Trash2,
    Upload,
  } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
  import { GITHUB_OWNER, GITHUB_REPO, updater } from '../lib/updater.svelte';
  import { api, isTauri } from '../lib/api';
  import { pad2 } from '../lib/date';
  import type { ImportPreview } from '../lib/types';

  let hotkeyDraft = $state('Alt+Shift+O');
  let proxyDraft = $state(updater.proxyPrefix);
  let importPreview = $state<ImportPreview | null>(null);
  let importing = $state(false);

  $effect(() => {
    proxyDraft = updater.proxyPrefix;
  });

  function saveProxyPrefix() {
    updater.setProxyPrefix(proxyDraft);
    proxyDraft = updater.proxyPrefix;
    app.showToast(
      updater.proxyPrefix ? `已保存下载代理前缀：${updater.proxyPrefix}` : '已恢复直连 GitHub 下载',
      false,
      'success'
    );
  }

  const themeOptions: Array<{ val: 'dark' | 'light' | 'system'; lbl: string; icon: typeof Moon }> = [
    { val: 'dark', lbl: '深色', icon: Moon },
    { val: 'light', lbl: '浅色', icon: Sun },
    { val: 'system', lbl: '跟随系统', icon: Monitor },
  ];

  let prefs = $derived(app.prefs);
  let reminderTimeValue = $derived(
    prefs ? `${pad2(prefs.reminder_hour)}:${pad2(prefs.reminder_min)}` : '21:30'
  );

  let lastCheckedText = $derived.by(() => {
    if (!updater.lastCheckedAt) return '';
    const d = new Date(updater.lastCheckedAt);
    return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  });

  $effect(() => {
    if (prefs?.hotkey) hotkeyDraft = prefs.hotkey;
  });

  async function onReminderTimeChange(val: string) {
    const [h, m] = val.split(':').map(Number);
    if (!Number.isNaN(h) && !Number.isNaN(m)) {
      await app.updatePrefs({ reminder_hour: h, reminder_min: m });
    }
  }

  async function saveHotkey() {
    await app.updatePrefs({ hotkey: hotkeyDraft.trim() });
    app.showToast(
      app.payload?.hotkey_active ? `全局热键已更新为 ${hotkeyDraft}` : '热键注册失败，可能与其他软件冲突',
      false,
      app.payload?.hotkey_active ? 'success' : 'error'
    );
  }

  async function handleExport(kind: 'json' | 'md_daily' | 'md_weekly' | 'csv', saveAs: boolean) {
    try {
      let dest: string | null = null;
      if (saveAs && isTauri()) {
        const defaults: Record<typeof kind, [string, string]> = {
          json: ['theother-backup.json', 'json'],
          md_daily: ['theother-daily.md', 'md'],
          md_weekly: ['theother-weekly.md', 'md'],
          csv: ['theother-tasks.csv', 'csv'],
        };
        dest = await api.pickSaveFile(defaults[kind][0], defaults[kind][1]);
        if (!dest) return;
      }
      const path = await api.exportData(kind, dest);
      app.showToast(`导出成功：${path}`, false, 'success');
    } catch (e) {
      app.showToast(String(e), false, 'error');
    }
  }

  async function startImportPicker() {
    try {
      const preview = await api.pickAndPreviewImportJson();
      if (!preview) return;
      importPreview = preview;
    } catch (e) {
      app.showToast(String(e), false, 'error');
    }
  }

  async function confirmImport(mode: 'merge' | 'replace') {
    if (!importPreview) return;
    importing = true;
    try {
      const [res] = await api.importJson(importPreview.path, mode);
      app.applyFullState(res.state, false);
      app.showToast(res.toast ?? '导入完成', true, 'success');
      importPreview = null;
    } catch (e) {
      app.showToast(String(e), false, 'error');
    } finally {
      importing = false;
    }
  }
</script>

{#if prefs}
  <div class="h-full overflow-y-auto">
    <div class="max-w-[820px] mx-auto px-4 py-4 md:px-6 md:py-6 space-y-5 md:space-y-6">
      <header>
        <h1 class="text-[20px] md:text-[22px] font-semibold tracking-tight">设置与数据</h1>
        <p class="text-[12.5px] mt-0.5" style="color: var(--text-muted);">
          {isTauri()
            ? '外观偏好、桌面常驻、后台提醒以及兼容旧版存档的数据管理'
            : '外观偏好、手机端通知提醒以及与电脑版完全兼容的 JSON 数据导入导出'}
        </p>
      </header>

      <!-- 1. Appearance -->
      <section class="surface-card p-4 md:p-5 space-y-4">
        <div class="flex items-center gap-2 text-[14px] font-semibold">
          <Palette class="w-4 h-4" style="color: var(--accent);" /> 外观与动效
        </div>

        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="text-[13.5px] font-medium">界面主题</div>
            <div class="text-[12px]" style="color: var(--text-muted);">深色黑曜石 / 清爽浅色 / 跟随系统</div>
          </div>
          <div class="grid grid-cols-3 sm:flex p-0.5 rounded-lg shrink-0" style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);">
            {#each themeOptions as opt}
              {const Icon = $derived(opt.icon)}
              {const active = $derived(prefs.theme_mode === opt.val)}
              <button
                type="button"
                class="h-8 px-2.5 sm:px-3 rounded-md text-[12.5px] flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                style="background: {active ? 'var(--bg-card)' : 'transparent'}; color: {active ? 'var(--text-primary)' : 'var(--text-muted)'};"
                onclick={() => app.updatePrefs({ theme_mode: opt.val })}
              >
                <Icon class="w-3.5 h-3.5 shrink-0" /> {opt.lbl}
              </button>
            {/each}
          </div>
        </div>

        <label class="flex items-center justify-between gap-4 pt-3 border-t cursor-pointer" style="border-color: var(--border-subtle);">
          <div>
            <div class="text-[13.5px] font-medium">减少动态效果</div>
            <div class="text-[12px]" style="color: var(--text-muted);">关闭抽屉滑入与弹窗缩放动画，瞬时响应</div>
          </div>
          <input
            type="checkbox"
            checked={prefs.reduce_motion}
            onchange={(e) => app.updatePrefs({ reduce_motion: e.currentTarget.checked })}
            class="w-4 h-4 accent-[var(--accent)] cursor-pointer"
          />
        </label>
      </section>

      <!-- 2. Desktop & Tray (Shown only on Windows Desktop Tauri app) -->
      {#if isTauri()}
      <section class="surface-card p-5 space-y-4">
        <div class="flex items-center gap-2 text-[14px] font-semibold">
          <Keyboard class="w-4 h-4" style="color: var(--accent);" /> 桌面常驻与热键
        </div>

        <label class="flex items-center justify-between gap-4 cursor-pointer">
          <div>
            <div class="text-[13.5px] font-medium">关闭窗口时最小化到系统托盘</div>
            <div class="text-[12px]" style="color: var(--text-muted);">后台线程保持运行，定时提醒与专注计时不会中断</div>
          </div>
          <input
            type="checkbox"
            checked={prefs.close_to_tray}
            onchange={(e) => app.updatePrefs({ close_to_tray: e.currentTarget.checked })}
            class="w-4 h-4 accent-[var(--accent)] cursor-pointer"
          />
        </label>

        <label class="flex items-center justify-between gap-4 pt-3 border-t cursor-pointer" style="border-color: var(--border-subtle);">
          <div>
            <div class="text-[13.5px] font-medium">开机自动启动</div>
            <div class="text-[12px]" style="color: var(--text-muted);">登录 Windows 后自动拉起，确保每日打卡提醒按时送达</div>
          </div>
          <input
            type="checkbox"
            checked={app.payload?.autostart_enabled ?? prefs.launch_at_startup}
            onchange={(e) => app.updatePrefs({ launch_at_startup: e.currentTarget.checked })}
            class="w-4 h-4 accent-[var(--accent)] cursor-pointer"
          />
        </label>

        <div class="flex items-center justify-between gap-4 pt-3 border-t" style="border-color: var(--border-subtle);">
          <div>
            <div class="text-[13.5px] font-medium flex items-center gap-2">
              <span>全局唤起热键</span>
              <span
                class="text-[11px] px-1.5 py-0.5 rounded"
                style="
                  background: {app.payload?.hotkey_active ? 'var(--success-soft)' : 'var(--warning-soft)'};
                  color: {app.payload?.hotkey_active ? 'var(--success)' : 'var(--warning)'};
                "
              >
                {app.payload?.hotkey_active ? '已生效' : '未激活 / 冲突'}
              </span>
            </div>
            <div class="text-[12px]" style="color: var(--text-muted);">任意窗口按此组合键呼出或隐藏 The Other（留空禁用）</div>
          </div>
          <div class="flex items-center gap-2">
            <input
              type="text"
              bind:value={hotkeyDraft}
              placeholder="Alt+Shift+O"
              class="input-base w-36 h-8.5 px-2.5 text-[12.5px] font-mono-num"
            />
            <button type="button" class="btn-outline h-8.5 px-3 text-[12.5px] cursor-pointer" onclick={saveHotkey}>
              应用
            </button>
          </div>
        </div>
      </section>
      {/if}

      <!-- 3. Reminders & Focus -->
      <section class="surface-card p-4 md:p-5 space-y-4">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-[14px] font-semibold">
            <Bell class="w-4 h-4 shrink-0" style="color: var(--accent);" /> 提醒与专注计时
          </div>
          <button
            type="button"
            class="btn-outline h-7.5 px-2.5 text-[12px] shrink-0 whitespace-nowrap cursor-pointer"
            onclick={async () => {
              try {
                await api.testNotification();
                app.showToast('已发送测试通知', false, 'success');
              } catch (e) {
                app.showToast(String(e), false, 'error');
              }
            }}
          >
            发送测试通知
          </button>
        </div>

        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="text-[13.5px] font-medium">每日习惯打卡提醒</div>
            <div class="text-[12px]" style="color: var(--text-muted);">
              {isTauri()
                ? '到点若仍有今日未完成习惯，弹出系统通知（最小化到托盘也有效）'
                : '到点弹出手机本地通知提醒今日打卡（锁屏后台也有效）'}
            </div>
          </div>
          <div class="flex items-center justify-between sm:justify-end gap-3 shrink-0">
            <input
              type="time"
              disabled={!prefs.reminder_enabled}
              value={reminderTimeValue}
              onchange={(e) => onReminderTimeChange(e.currentTarget.value)}
              class="input-base h-8.5 px-2.5 text-[13px] font-mono-num disabled:opacity-40"
            />
            <label class="flex items-center gap-1.5 text-[12.5px] cursor-pointer">
              <input
                type="checkbox"
                checked={prefs.reminder_enabled}
                onchange={(e) => app.updatePrefs({ reminder_enabled: e.currentTarget.checked })}
                class="w-4 h-4 accent-[var(--accent)] cursor-pointer"
              />
              <span class="sm:hidden" style="color: var(--text-secondary);">开启提醒</span>
            </label>
          </div>
        </div>

        <label class="flex items-center justify-between gap-4 pt-3 border-t cursor-pointer" style="border-color: var(--border-subtle);">
          <div>
            <div class="text-[13.5px] font-medium">任务具体时间提醒</div>
            <div class="text-[12px]" style="color: var(--text-muted);">当日任务设置了提醒时间（HH:MM）时自动推送通知</div>
          </div>
          <input
            type="checkbox"
            checked={prefs.task_reminders_enabled}
            onchange={(e) => app.updatePrefs({ task_reminders_enabled: e.currentTarget.checked })}
            class="w-4 h-4 accent-[var(--accent)] cursor-pointer"
          />
        </label>

        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t" style="border-color: var(--border-subtle);">
          <div class="min-w-0">
            <div class="text-[13.5px] font-medium flex items-center gap-1.5">
              <Timer class="w-3.5 h-3.5 shrink-0" style="color: var(--text-muted);" />
              <span>默认专注时长 & 完成提示音</span>
            </div>
            <div class="text-[12px]" style="color: var(--text-muted);">一键专注默认分钟数，以及计时结束时播放柔和提示音</div>
          </div>
          <div class="flex items-center justify-between sm:justify-end gap-3 shrink-0">
            <div class="flex items-center gap-1.5 shrink-0">
              <input
                type="number"
                min="1"
                max="180"
                value={prefs.focus_default_mins}
                onchange={(e) => app.updatePrefs({ focus_default_mins: Math.max(1, Math.min(180, Number(e.currentTarget.value) || 25)) })}
                class="input-base w-16 h-8 px-2 text-center font-mono-num text-[13px]"
              />
              <span class="text-[12px] whitespace-nowrap" style="color: var(--text-muted);">分钟</span>
            </div>
            <label class="flex items-center gap-1.5 text-[12.5px] whitespace-nowrap shrink-0 cursor-pointer">
              <input
                type="checkbox"
                checked={prefs.focus_sound}
                onchange={(e) => app.updatePrefs({ focus_sound: e.currentTarget.checked })}
                class="w-4 h-4 accent-[var(--accent)] cursor-pointer"
              />
              <span>提示音</span>
            </label>
          </div>
        </div>
      </section>

      <!-- 4. Data Backup, Import & Export -->
      <section class="surface-card p-4 md:p-5 space-y-4">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2 text-[14px] font-semibold">
            <Database class="w-4 h-4" style="color: var(--accent);" /> 数据存储与导入导出
          </div>
          {#if isTauri()}
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="btn-outline h-7.5 px-2.5 text-[12px] flex items-center gap-1.5 cursor-pointer"
                onclick={() => api.openFolder('data')}
              >
                <FolderOpen class="w-3.5 h-3.5" /> 打开数据目录
              </button>
              <button
                type="button"
                class="btn-outline h-7.5 px-2.5 text-[12px] flex items-center gap-1.5 cursor-pointer"
                onclick={() => api.openFolder('exports')}
              >
                <FolderOpen class="w-3.5 h-3.5" /> 打开导出目录
              </button>
            </div>
          {/if}
        </div>

        <div class="rounded-lg px-3 py-2 text-[12px] font-mono-num flex flex-wrap items-center justify-between gap-1.5" style="background: var(--bg-subtle); color: var(--text-secondary);">
          <span class="truncate min-w-0">存档位置：{app.payload?.paths.store_file}</span>
          <span class="inline-flex items-center gap-1 shrink-0" style="color: var(--success);">
            <CheckCircle2 class="w-3.5 h-3.5" /> 兼容 Schema {app.data?.schema ?? 6}
          </span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            class="btn-outline p-3 text-left flex items-center justify-between cursor-pointer"
            onclick={() => handleExport('json', true)}
          >
            <div>
              <div class="text-[13px] font-medium">导出完整 JSON 备份</div>
              <div class="text-[11.5px]" style="color: var(--text-muted);">含任务、习惯、专注记录与清单分类</div>
            </div>
            <Download class="w-4 h-4 shrink-0" style="color: var(--accent);" />
          </button>

          <button
            type="button"
            class="btn-outline p-3 text-left flex items-center justify-between cursor-pointer"
            onclick={startImportPicker}
          >
            <div>
              <div class="text-[13px] font-medium">导入 JSON 备份</div>
              <div class="text-[11.5px]" style="color: var(--text-muted);">支持安全合并或整库覆盖（均支持撤销）</div>
            </div>
            <Upload class="w-4 h-4 shrink-0" style="color: var(--accent);" />
          </button>

          <button
            type="button"
            class="btn-outline p-3 text-left flex items-center justify-between cursor-pointer"
            onclick={() => handleExport('md_weekly', true)}
          >
            <div>
              <div class="text-[13px] font-medium">导出 Markdown 周报</div>
              <div class="text-[11.5px]" style="color: var(--text-muted);">近 7 天习惯表、任务与专注汇总</div>
            </div>
            <Download class="w-4 h-4 shrink-0" style="color: var(--text-secondary);" />
          </button>

          <button
            type="button"
            class="btn-outline p-3 text-left flex items-center justify-between cursor-pointer"
            onclick={() => handleExport('csv', true)}
          >
            <div>
              <div class="text-[13px] font-medium">导出任务 CSV（Excel 友好）</div>
              <div class="text-[11.5px]" style="color: var(--text-muted);">UTF-8 BOM 编码，含清单、提醒与专注时长</div>
            </div>
            <Download class="w-4 h-4 shrink-0" style="color: var(--text-secondary);" />
          </button>
        </div>
      </section>

      <!-- 5. Projects Management -->
      {#if app.projects.length > 0}
        <section class="surface-card p-4 md:p-5 space-y-3">
          <div class="text-[14px] font-semibold">清单分类管理</div>
          <div class="divide-y" style="border-color: var(--border-subtle);">
            {#each app.projects as p (p.id)}
              <div class="py-2 flex items-center justify-between">
                <div class="flex items-center gap-2.5 text-[13.5px]">
                  <span class="w-2.5 h-2.5 rounded-full" style="background: {p.color};"></span>
                  <span>{p.name}</span>
                </div>
                <button
                  type="button"
                  class="btn-ghost h-7 px-2 text-[12px] flex items-center gap-1 cursor-pointer"
                  style="color: var(--danger);"
                  onclick={() => app.deleteProject(p.id)}
                >
                  <Trash2 class="w-3.5 h-3.5" /> 删除
                </button>
              </div>
            {/each}
          </div>
        </section>
      {/if}

      <!-- 6. App Version & GitHub Releases Updater -->
      <section class="surface-card p-4 md:p-5 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2.5">
          <div class="flex items-center gap-2 text-[14px] font-semibold">
            <RefreshCw class="w-4 h-4 shrink-0" style="color: var(--accent);" />
            <span>应用更新与版本</span>
            <span
              class="text-[11px] font-mono-num font-medium px-2 py-0.5 rounded-md"
              style="background: var(--accent-soft); color: var(--accent);"
            >
              v{updater.currentVersion}
            </span>
          </div>

          <button
            type="button"
            disabled={updater.status === 'checking' || updater.status === 'downloading'}
            class="btn-primary h-8 px-3 text-[12.5px] flex items-center gap-1.5 shrink-0 whitespace-nowrap cursor-pointer"
            onclick={() => updater.checkForUpdate(false)}
          >
            {#if updater.status === 'checking'}
              <Loader2 class="w-3.5 h-3.5 animate-spin" /> 检查中...
            {:else}
              <RefreshCw class="w-3.5 h-3.5" /> 检查更新
            {/if}
          </button>
        </div>

        <!-- Repo & Platform Info -->
        <div
          class="rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]"
          style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);"
        >
          <div class="flex items-center gap-2 min-w-0">
            <span style="color: var(--text-muted);">当前平台：{updater.platformLabel}</span>
            {#if lastCheckedText}
              <span style="color: var(--text-muted);">· 上次检查 {lastCheckedText}</span>
            {/if}
          </div>
          <button
            type="button"
            class="inline-flex items-center gap-1 font-mono-num hover:underline cursor-pointer shrink-0"
            style="color: var(--accent);"
            onclick={() => updater.openRepoPage()}
          >
            <span>{GITHUB_OWNER}/{GITHUB_REPO}</span>
            <ExternalLink class="w-3 h-3" />
          </button>
        </div>

        <!-- Live Update Status Feedback -->
        {#if updater.hasUpdate && updater.latest}
          <div
            class="rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            style="background: var(--accent-soft); border: 1px solid var(--accent-ring);"
          >
            <div class="flex items-start gap-2.5 min-w-0">
              <Sparkles class="w-4 h-4 shrink-0 mt-0.5" style="color: var(--accent);" />
              <div class="min-w-0">
                <div class="text-[13.5px] font-semibold" style="color: var(--text-primary);">
                  发现新版本 <span class="font-mono-num" style="color: var(--accent);">v{updater.latest.version}</span>
                </div>
                <div class="text-[12px] mt-0.5 truncate" style="color: var(--text-secondary);">
                  {updater.latest.asset ? `可下载：${updater.latest.asset.name}` : '已发布到 GitHub Releases'}
                </div>
              </div>
            </div>
            <button
              type="button"
              class="btn-primary h-8.5 px-3.5 text-[12.5px] shrink-0 whitespace-nowrap cursor-pointer"
              onclick={() => (updater.modalOpen = true)}
            >
              查看详情并更新
            </button>
          </div>
        {:else if updater.status === 'up-to-date' && updater.infoMessage}
          <div
            class="rounded-xl px-3.5 py-2.5 text-[12.5px] flex items-center gap-2"
            style="background: var(--success-soft); color: var(--success);"
          >
            <CheckCircle2 class="w-4 h-4 shrink-0" />
            <span>{updater.infoMessage}</span>
          </div>
        {:else if updater.status === 'error' && updater.errorMessage}
          <div
            class="rounded-xl px-3.5 py-2.5 text-[12px] flex flex-wrap items-center justify-between gap-2"
            style="background: var(--danger-soft); color: var(--danger);"
          >
            <span class="break-words flex-1 min-w-0">{updater.errorMessage}</span>
            <button
              type="button"
              class="btn-outline h-7 px-2.5 text-[11.5px] shrink-0 whitespace-nowrap cursor-pointer"
              onclick={() => updater.openReleasesPage()}
            >
              前往 GitHub 查看
            </button>
          </div>
        {/if}

        <label class="flex items-center justify-between gap-4 pt-3 border-t cursor-pointer" style="border-color: var(--border-subtle);">
          <div>
            <div class="text-[13.5px] font-medium">启动时自动检查更新</div>
            <div class="text-[12px]" style="color: var(--text-muted);">每隔 6 小时静默检测 GitHub Releases 新版本（发现更新仅温和提示）</div>
          </div>
          <input
            type="checkbox"
            checked={updater.autoCheck}
            onchange={(e) => updater.setAutoCheck(e.currentTarget.checked)}
            class="w-4 h-4 accent-[var(--accent)] cursor-pointer shrink-0"
          />
        </label>

        <!-- Optional Custom GitHub Download Proxy Prefix -->
        <div class="space-y-2 pt-3 border-t" style="border-color: var(--border-subtle);">
          <div>
            <div class="text-[13.5px] font-medium">自定义下载代理前缀（可选）</div>
            <div class="text-[12px]" style="color: var(--text-muted);">
              仅用于加速 GitHub 安装包下载（如填写 <span class="font-mono-num">https://gh-proxy.com/</span> 或自建代理，留空则直连）
            </div>
          </div>
          <div class="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <input
              type="url"
              enterkeyhint="done"
              bind:value={proxyDraft}
              placeholder="留空直连 GitHub，例如 https://gh-proxy.com/"
              class="input-base flex-1 min-w-0 h-8.5 px-2.5 text-[12.5px] font-mono-num"
              onkeydown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  saveProxyPrefix();
                }
              }}
            />
            <div class="flex items-center gap-1.5 shrink-0">
              {#if updater.proxyPrefix || proxyDraft.trim()}
                <button
                  type="button"
                  class="btn-ghost h-8.5 px-2.5 text-[12px] whitespace-nowrap cursor-pointer"
                  onclick={() => {
                    proxyDraft = '';
                    saveProxyPrefix();
                  }}
                >
                  清空
                </button>
              {/if}
              <button
                type="button"
                class="btn-outline h-8.5 px-3 text-[12.5px] whitespace-nowrap cursor-pointer"
                onclick={saveProxyPrefix}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
{/if}

<!-- Import Confirmation Modal -->
{#if importPreview}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50 flex items-center justify-center p-4 anim-fade"
    style="background: rgba(0, 0, 0, 0.55);"
    onclick={() => (importPreview = null)}
  >
    <div class="surface-modal w-full max-w-[420px] p-5 space-y-4 anim-pop" onclick={(e) => e.stopPropagation()}>
      <div>
        <h3 class="text-[15px] font-semibold">导入 JSON 数据</h3>
        <p class="text-[12px] mt-1 font-mono-num break-all" style="color: var(--text-muted);">{importPreview.path}</p>
      </div>

      <div class="rounded-lg p-3 grid grid-cols-2 gap-2 text-[12.5px]" style="background: var(--bg-subtle);">
        <div>任务：<strong class="font-mono-num">{importPreview.task_count}</strong> 条</div>
        <div>习惯：<strong class="font-mono-num">{importPreview.habit_count}</strong> 项</div>
        <div>清单：<strong class="font-mono-num">{importPreview.project_count}</strong> 个</div>
        <div>专注记录：<strong class="font-mono-num">{importPreview.focus_count}</strong> 次</div>
      </div>

      <p class="text-[12px]" style="color: var(--text-secondary);">
        {app.isMobile
          ? '「合并导入」会保留现有数据并去重追加；「整库覆盖」会替换全部任务与习惯（覆盖前自动备份且支持撤销）。'
          : '「合并导入」会保留现有数据并去重追加；「整库覆盖」会替换全部任务与习惯（覆盖前自动备份且可 Ctrl+Z 撤销）。'}
      </p>

      <div class="flex items-center justify-end gap-2">
        <button type="button" class="btn-ghost h-8.5 px-3 text-[12.5px] cursor-pointer" onclick={() => (importPreview = null)}>
          取消
        </button>
        <button
          type="button"
          disabled={importing}
          class="btn-outline h-8.5 px-3 text-[12.5px] cursor-pointer"
          style="color: var(--danger);"
          onclick={() => confirmImport('replace')}
        >
          整库覆盖
        </button>
        <button
          type="button"
          disabled={importing}
          class="btn-primary h-8.5 px-4 text-[12.5px] cursor-pointer"
          onclick={() => confirmImport('merge')}
        >
          合并导入
        </button>
      </div>
    </div>
  </div>
{/if}
