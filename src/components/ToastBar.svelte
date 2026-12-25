<script lang="ts">
  import { Undo2, X } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
</script>

{#if app.toast}
  <div
    class="fixed bottom-18 md:bottom-5 left-1/2 -translate-x-1/2 z-50 surface-popover px-3.5 py-2 flex items-center gap-3 text-[13px] max-w-[92vw] anim-toast"
    style="
      border-color: {app.toast.tone === 'error'
        ? 'rgba(248, 113, 113, 0.4)'
        : app.toast.tone === 'success'
          ? 'rgba(52, 211, 153, 0.4)'
          : 'var(--border-default)'};
    "
  >
    <span
      style="color: {app.toast.tone === 'error'
        ? 'var(--danger)'
        : app.toast.tone === 'success'
          ? 'var(--success)'
          : 'var(--text-primary)'};"
    >
      {app.toast.text}
    </span>

    {#if app.toast.undoable && app.payload?.history.can_undo}
      <button
        type="button"
        class="flex items-center gap-1 text-[12px] font-medium px-2 py-0.5 rounded-md cursor-pointer transition-colors"
        style="background: var(--accent-soft); color: var(--accent);"
        onclick={() => app.undo()}
      >
        <Undo2 class="w-3 h-3" /> 撤销
      </button>
    {/if}

    <button
      type="button"
      class="btn-ghost w-5 h-5 flex items-center justify-center cursor-pointer"
      onclick={() => (app.toast = null)}
    >
      <X class="w-3 h-3" />
    </button>
  </div>
{/if}
