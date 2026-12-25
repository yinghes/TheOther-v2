<script lang="ts">
  import { app } from '../lib/store.svelte';
</script>

{#if app.contextMenu}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="fixed inset-0 z-50"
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
{/if}
