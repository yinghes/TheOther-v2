<script lang="ts">
  import { X } from '@lucide/svelte';
  import { app } from '../lib/store.svelte';
</script>

{#if app.contextMenu}
  <!-- Desktop Floating Context Menu -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="hidden md:block fixed inset-0 z-50"
    onclick={() => (app.contextMenu = null)}
    oncontextmenu={(e) => {
      e.preventDefault();
      app.contextMenu = null;
    }}
  >
    <div
      class="surface-popover fixed min-w-[184px] p-1.5 anim-pop"
      style="left: {app.contextMenu.x}px; top: {app.contextMenu.y}px;"
      onclick={(e) => e.stopPropagation()}
    >
      {#each app.contextMenu.items as item}
        {#if item.divider}
          <div class="my-1 border-t" style="border-color: var(--border-subtle);"></div>
        {:else}
          <button
            type="button"
            disabled={item.disabled}
            class="w-full flex items-center justify-between gap-4 px-2.5 h-8 rounded-md text-[12.5px] transition-colors cursor-pointer disabled:opacity-40"
            style="
              color: {item.danger ? 'var(--danger)' : item.active ? 'var(--accent)' : 'var(--text-primary)'};
              background: {item.active ? 'var(--accent-soft)' : 'transparent'};
            "
            onmouseenter={(e) => {
              if (!item.active) e.currentTarget.style.background = item.danger ? 'var(--danger-soft)' : 'var(--bg-hover)';
            }}
            onmouseleave={(e) => {
              if (!item.active) e.currentTarget.style.background = 'transparent';
            }}
            onclick={() => {
              app.contextMenu = null;
              item.onClick?.();
            }}
          >
            <span>{item.label}</span>
            {#if item.shortcut}
              <span class="text-[11px] font-mono-num" style="color: var(--text-muted);">{item.shortcut}</span>
            {/if}
          </button>
        {/if}
      {/each}
    </div>
  </div>

  <!-- Mobile Bottom Action Sheet -->
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="md:hidden fixed inset-0 z-50 flex items-end anim-fade"
    style="background: rgba(0, 0, 0, 0.56); backdrop-filter: blur(3px);"
    onclick={() => (app.contextMenu = null)}
  >
    <div
      class="w-full rounded-t-2xl border-t p-4 space-y-2.5 max-h-[78dvh] flex flex-col safe-bottom anim-sheet"
      style="background: var(--bg-elevated); border-color: var(--border-default); box-shadow: var(--shadow-lg);"
      onclick={(e) => e.stopPropagation()}
    >
      <div class="w-10 h-1 rounded-full mx-auto shrink-0" style="background: var(--border-strong);"></div>
      <div class="flex items-center justify-between px-1 shrink-0">
        <span class="text-[14px] font-semibold truncate" style="color: var(--text-primary);">
          {app.contextMenu.title ?? '快捷操作'}
        </span>
        <button
          type="button"
          class="btn-ghost w-8 h-8 flex items-center justify-center cursor-pointer"
          onclick={() => (app.contextMenu = null)}
        >
          <X class="w-4 h-4" />
        </button>
      </div>

      <div class="overflow-y-auto space-y-1">
        {#each app.contextMenu.items as item}
          {#if item.divider}
            <div class="my-1.5 border-t" style="border-color: var(--border-subtle);"></div>
          {:else}
            <button
              type="button"
              disabled={item.disabled}
              class="w-full flex items-center justify-between gap-3 px-3.5 h-11 rounded-xl text-[14px] text-left cursor-pointer transition-colors disabled:opacity-40"
              style="
                color: {item.danger ? 'var(--danger)' : item.active ? 'var(--accent)' : 'var(--text-primary)'};
                background: {item.danger ? 'var(--danger-soft)' : item.active ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
              "
              onclick={() => {
                app.contextMenu = null;
                item.onClick?.();
              }}
            >
              <span class="truncate">{item.label}</span>
            </button>
          {/if}
        {/each}
      </div>
    </div>
  </div>
{/if}
