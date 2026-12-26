<script lang="ts">
  import {
    AlertTriangle,
    ArrowRight,
    CheckCircle2,
    Download,
    ExternalLink,
    Loader2,
    Package,
    RefreshCw,
    ShieldAlert,
    Sparkles,
    X,
  } from '@lucide/svelte';
  import { formatBytes, updater } from '../lib/updater.svelte';
  import { isCapacitorNative, isTauri } from '../lib/api';

  let info = $derived(updater.latest);

  let publishedDate = $derived.by(() => {
    if (!info?.publishedAt) return '';
    const d = new Date(info.publishedAt);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });

  let noteLines = $derived.by(() => {
    if (!info?.notes) return [];
    return info.notes
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  });

  let progressText = $derived.by(() => {
    const p = updater.progress;
    const dl = formatBytes(p.downloaded);
    const tot = formatBytes(p.total);
    if (p.percent >= 0 && tot) return `${p.percent}% · ${dl} / ${tot}`;
    if (dl) return `已下载 ${dl}`;
    return '正在连接下载服务器...';
  });

  let primaryCtaLabel = $derived.by(() => {
    if (updater.status === 'installing') return '正在重启更新...';
    if (isCapacitorNative() && updater.downloadedPath) return '立即安装更新';
    if (info?.asset) {
      if (isCapacitorNative() || isTauri()) return '立即下载并更新';
      return '下载安装包';
    }
    return '前往 GitHub 下载';
  });
</script>

{#if updater.modalOpen && info}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50 flex items-end md:items-center justify-center md:p-4 anim-fade"
    style="background: rgba(0, 0, 0, 0.6); backdrop-filter: blur(4px);"
    onclick={() => {
      if (updater.status !== 'downloading' && updater.status !== 'installing') {
        updater.modalOpen = false;
      }
    }}
  >
    <div
      class="w-full md:max-w-[460px] rounded-t-2xl md:rounded-2xl border-t md:border p-5 space-y-4 max-h-[86dvh] flex flex-col safe-bottom anim-sheet md:anim-pop"
      style="background: var(--bg-elevated); border-color: var(--border-default); box-shadow: var(--shadow-lg);"
      onclick={(e) => e.stopPropagation()}
    >
      <!-- Mobile grab handle -->
      <div class="md:hidden w-10 h-1 rounded-full mx-auto -mt-1.5 shrink-0" style="background: var(--border-strong);"></div>

      <!-- Header -->
      <div class="flex items-start justify-between gap-3 shrink-0">
        <div class="flex items-center gap-2.5 min-w-0">
          <span
            class="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
            style="background: var(--accent-soft); color: var(--accent); border: 1px solid var(--accent-ring);"
          >
            <Sparkles class="w-4.5 h-4.5" />
          </span>
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h3 class="text-[15.5px] font-semibold tracking-tight">发现新版本</h3>
              {#if info.prerelease}
                <span class="text-[10.5px] px-1.5 py-0.5 rounded" style="background: var(--warning-soft); color: var(--warning);">
                  预览版
                </span>
              {/if}
            </div>
            <div class="flex items-center gap-1.5 mt-0.5 text-[12px] font-mono-num" style="color: var(--text-muted);">
              <span>v{updater.currentVersion}</span>
              <ArrowRight class="w-3 h-3" />
              <span class="font-semibold" style="color: var(--accent);">v{info.version}</span>
              {#if publishedDate}
                <span>· {publishedDate}</span>
              {/if}
            </div>
          </div>
        </div>

        {#if updater.status !== 'downloading' && updater.status !== 'installing'}
          <button
            type="button"
            class="btn-ghost w-7.5 h-7.5 flex items-center justify-center shrink-0 cursor-pointer"
            aria-label="关闭"
            onclick={() => (updater.modalOpen = false)}
          >
            <X class="w-4 h-4" />
          </button>
        {/if}
      </div>

      <!-- Asset Info Pill -->
      {#if info.asset}
        <div
          class="rounded-xl px-3 py-2.5 space-y-1.5 text-[12.5px] shrink-0"
          style="background: var(--bg-subtle); border: 1px solid var(--border-subtle);"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="flex items-center gap-2 min-w-0">
              <Package class="w-4 h-4 shrink-0" style="color: var(--accent);" />
              <span class="font-mono-num truncate">{info.asset.name}</span>
            </span>
            {#if info.asset.size > 0}
              <span class="font-mono-num text-[11.5px] shrink-0" style="color: var(--text-muted);">
                {formatBytes(info.asset.size)}
              </span>
            {/if}
          </div>
          {#if updater.proxyPrefix}
            <div class="text-[11px] font-mono-num truncate" style="color: var(--accent);">
              下载代理：{updater.proxyPrefix}
            </div>
          {/if}
          {#if updater.alternateAssets.length > 0 && updater.status !== 'downloading' && updater.status !== 'installing'}
            <div class="flex items-center flex-wrap gap-1.5 pt-1 border-t" style="border-color: var(--border-subtle);">
              <span class="text-[11px]" style="color: var(--text-muted);">其他包：</span>
              {#each updater.alternateAssets as alt (alt.name)}
                <button
                  type="button"
                  class="text-[11px] font-mono-num px-2 py-0.5 rounded-md cursor-pointer hover:underline"
                  style="background: var(--bg-card); color: var(--text-secondary);"
                  onclick={() => updater.startDownloadAndInstall({ asset: alt })}
                >
                  {alt.name}
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {/if}

      <!-- Release Notes -->
      <div
        class="flex-1 min-h-0 overflow-y-auto rounded-xl p-3.5 space-y-1.5 text-[13px] leading-relaxed"
        style="background: var(--bg-card); border: 1px solid var(--border-subtle);"
      >
        <div class="text-[11.5px] font-medium mb-1" style="color: var(--text-muted);">更新日志</div>
        {#if noteLines.length === 0}
          <p class="text-[12.5px]" style="color: var(--text-muted);">
            本次发布包含体验优化与问题修复，详见 GitHub Release 说明。
          </p>
        {:else}
          {#each noteLines as line}
            {#if line.startsWith('### ') || line.startsWith('## ') || line.startsWith('# ')}
              <div class="text-[13px] font-semibold pt-1.5 first:pt-0" style="color: var(--text-primary);">
                {line.replace(/^#+\s*/, '')}
              </div>
            {:else if line.startsWith('- ') || line.startsWith('* ')}
              <div class="flex items-start gap-2 text-[12.5px]" style="color: var(--text-secondary);">
                <span class="mt-1.5 w-1.5 h-1.5 rounded-full shrink-0" style="background: var(--accent);"></span>
                <span class="break-words">{line.slice(2)}</span>
              </div>
            {:else}
              <p class="text-[12.5px] break-words" style="color: var(--text-secondary);">{line}</p>
            {/if}
          {/each}
        {/if}
      </div>

      <!-- Download Progress Bar -->
      {#if updater.status === 'downloading'}
        <div class="space-y-1.5 shrink-0">
          <div class="flex items-center justify-between text-[12px]">
            <span class="flex items-center gap-1.5" style="color: var(--accent);">
              <Loader2 class="w-3.5 h-3.5 animate-spin" /> 正在下载更新包...
            </span>
            <span class="font-mono-num" style="color: var(--text-secondary);">{progressText}</span>
          </div>
          <div class="w-full h-2 rounded-full overflow-hidden" style="background: var(--bg-active);">
            <div
              class="h-full rounded-full transition-[width] duration-150"
              style="
                width: {updater.progress.percent >= 0 ? Math.max(4, updater.progress.percent) : 35}%;
                background: var(--accent);
              "
            ></div>
          </div>
        </div>
      {/if}

      <!-- Android Unknown Sources Permission Hint -->
      {#if updater.needInstallPermission}
        <div
          class="rounded-xl px-3 py-2.5 text-[12px] flex items-start gap-2 shrink-0"
          style="background: var(--warning-soft); color: var(--warning);"
        >
          <ShieldAlert class="w-4 h-4 shrink-0 mt-0.5" />
          <span>安装包已就绪。请在刚打开的系统设置中开启「允许来自此来源的应用」，返回本页面点击「立即安装更新」即可。</span>
        </div>
      {/if}

      <!-- Info / Error Feedback -->
      {#if updater.status === 'error' && updater.errorMessage}
        <div
          class="rounded-xl px-3 py-2.5 text-[12px] flex flex-wrap items-center justify-between gap-2 shrink-0"
          style="background: var(--danger-soft); color: var(--danger);"
        >
          <span class="flex items-start gap-2 flex-1 min-w-0">
            <AlertTriangle class="w-4 h-4 shrink-0 mt-0.5" />
            <span class="break-words">{updater.errorMessage}</span>
          </span>
          {#if updater.lastDownloadUsedProxy}
            <button
              type="button"
              class="btn-outline h-7 px-2.5 text-[11.5px] shrink-0 whitespace-nowrap cursor-pointer"
              onclick={() => updater.retryDirectDownload()}
            >
              直连重试
            </button>
          {/if}
        </div>
      {:else if updater.infoMessage && (updater.status === 'ready' || updater.status === 'installing')}
        <div
          class="rounded-xl px-3 py-2.5 text-[12px] flex items-start gap-2 shrink-0"
          style="background: var(--success-soft); color: var(--success);"
        >
          <CheckCircle2 class="w-4 h-4 shrink-0 mt-0.5" />
          <span class="break-words">{updater.infoMessage}</span>
        </div>
      {/if}

      <!-- Footer Actions -->
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1 shrink-0">
        {#if updater.status === 'downloading'}
          <button
            type="button"
            class="btn-outline w-full h-10 md:h-9 text-[13px] cursor-pointer"
            style="color: var(--danger);"
            onclick={() => updater.cancelDownload()}
          >
            取消下载
          </button>
        {:else}
          <div class="flex items-center gap-1.5 order-2 sm:order-1">
            <button
              type="button"
              class="btn-ghost h-9 px-2.5 text-[12px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
              onclick={() => updater.openReleasesPage()}
            >
              <ExternalLink class="w-3.5 h-3.5" /> GitHub 发布页
            </button>
            <button
              type="button"
              class="btn-ghost h-9 px-2.5 text-[12px] cursor-pointer whitespace-nowrap"
              onclick={() => updater.skipLatestVersion()}
            >
              忽略此版本
            </button>
          </div>

          <button
            type="button"
            disabled={updater.status === 'installing'}
            class="btn-primary order-1 sm:order-2 h-10 md:h-9 px-4 text-[13px] flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            onclick={() => updater.startDownloadAndInstall()}
          >
            {#if updater.status === 'installing'}
              <RefreshCw class="w-3.5 h-3.5 animate-spin" />
            {:else}
              <Download class="w-3.5 h-3.5" />
            {/if}
            <span>{primaryCtaLabel}</span>
          </button>
        {/if}
      </div>
    </div>
  </div>
{/if}
