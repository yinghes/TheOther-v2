<script lang="ts">
  import { Check, ChevronDown, Inbox, X } from '@lucide/svelte';

  export interface SelectOption {
    value: string;
    label: string;
    subtitle?: string;
    dotColor?: string;
    icon?: 'inbox';
  }

  interface Props {
    value: string;
    options: SelectOption[];
    title?: string;
    placeholder?: string;
    size?: 'sm' | 'md';
    align?: 'left' | 'right';
    fullWidth?: boolean;
    onchange: (val: string) => void;
  }

  let {
    value,
    options,
    title = '请选择',
    placeholder = '请选择',
    size = 'md',
    align = 'left',
    fullWidth = false,
    onchange,
  }: Props = $props();

  let open = $state(false);

  let selectedOption = $derived(options.find((o) => o.value === value) ?? null);

  function choose(val: string) {
    open = false;
    if (val !== value) onchange(val);
  }
</script>

<div class="relative {fullWidth ? 'w-full' : 'inline-block'}">
  <button
    type="button"
    class="input-base flex items-center justify-between gap-2 cursor-pointer transition-colors {fullWidth ? 'w-full' : ''} {size === 'sm' ? 'h-7 px-2.5 text-[11.5px]' : 'h-9 px-3 text-[13px]'}"
    style="border-color: {open ? 'var(--accent)' : 'var(--border-default)'};"
    onclick={(e) => {
      e.stopPropagation();
      open = !open;
    }}
  >
    <span class="flex items-center gap-2 min-w-0 truncate">
      {#if selectedOption?.dotColor}
        <span class="w-2 h-2 rounded-full shrink-0" style="background: {selectedOption.dotColor};"></span>
      {:else if selectedOption?.icon === 'inbox'}
        <Inbox class="w-3.5 h-3.5 shrink-0" style="color: var(--text-muted);" />
      {/if}
      <span class="truncate" style="color: {selectedOption ? 'var(--text-primary)' : 'var(--text-muted)'};">
        {selectedOption?.label ?? placeholder}
      </span>
    </span>
    <ChevronDown
      class="w-3.5 h-3.5 shrink-0 transition-transform duration-150"
      style="color: var(--text-muted); transform: rotate({open ? 180 : 0}deg);"
    />
  </button>

  {#if open}
    <!-- Desktop Dropdown Popover -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="hidden md:block fixed inset-0 z-40"
      onclick={(e) => {
        e.stopPropagation();
        open = false;
      }}
    ></div>

    <div
      class="hidden md:block surface-popover absolute top-full mt-1.5 z-50 min-w-[168px] max-h-64 overflow-y-auto p-1.5 anim-pop {align === 'right' ? 'right-0' : 'left-0'} {fullWidth ? 'w-full' : ''}"
    >
      {#each options as opt (opt.value)}
        {const active = $derived(opt.value === value)}
        <button
          type="button"
          class="w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-lg text-[12.5px] text-left cursor-pointer transition-colors"
          style="
            background: {active ? 'var(--accent-soft)' : 'transparent'};
            color: {active ? 'var(--accent)' : 'var(--text-primary)'};
          "
          onmouseenter={(e) => {
            if (!active) e.currentTarget.style.background = 'var(--bg-hover)';
          }}
          onmouseleave={(e) => {
            if (!active) e.currentTarget.style.background = 'transparent';
          }}
          onclick={(e) => {
            e.stopPropagation();
            choose(opt.value);
          }}
        >
          <span class="flex items-center gap-2 min-w-0">
            {#if opt.dotColor}
              <span class="w-2 h-2 rounded-full shrink-0" style="background: {opt.dotColor};"></span>
            {:else if opt.icon === 'inbox'}
              <Inbox class="w-3.5 h-3.5 shrink-0 opacity-75" />
            {/if}
            <span class="truncate">{opt.label}</span>
          </span>
          {#if active}
            <Check class="w-3.5 h-3.5 shrink-0" strokeWidth={2.5} />
          {/if}
        </button>
      {/each}
    </div>

    <!-- Mobile Bottom Sheet -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="md:hidden fixed inset-0 z-50 flex items-end anim-fade"
      style="background: rgba(0, 0, 0, 0.56); backdrop-filter: blur(3px);"
      onclick={(e) => {
        e.stopPropagation();
        open = false;
      }}
    >
      <div
        class="w-full rounded-t-2xl border-t p-4 space-y-3 max-h-[72dvh] flex flex-col safe-bottom anim-sheet"
        style="background: var(--bg-elevated); border-color: var(--border-default); box-shadow: var(--shadow-lg);"
        onclick={(e) => e.stopPropagation()}
      >
        <div class="w-10 h-1 rounded-full mx-auto shrink-0" style="background: var(--border-strong);"></div>
        <div class="flex items-center justify-between shrink-0 px-0.5">
          <span class="text-[14.5px] font-semibold">{title}</span>
          <button
            type="button"
            class="btn-ghost w-8 h-8 flex items-center justify-center cursor-pointer"
            onclick={() => (open = false)}
          >
            <X class="w-4 h-4" />
          </button>
        </div>

        <div class="overflow-y-auto space-y-1.5 pb-1">
          {#each options as opt (opt.value)}
            {const active = $derived(opt.value === value)}
            <button
              type="button"
              class="w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-xl text-left cursor-pointer transition-colors"
              style="
                background: {active ? 'var(--accent-soft)' : 'var(--bg-subtle)'};
                border: 1px solid {active ? 'var(--accent-ring)' : 'var(--border-subtle)'};
                color: {active ? 'var(--accent)' : 'var(--text-primary)'};
              "
              onclick={() => choose(opt.value)}
            >
              <div class="flex items-center gap-2.5 min-w-0">
                {#if opt.dotColor}
                  <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background: {opt.dotColor};"></span>
                {:else if opt.icon === 'inbox'}
                  <Inbox class="w-4 h-4 shrink-0" style="color: {active ? 'var(--accent)' : 'var(--text-muted)'};" />
                {/if}
                <div class="min-w-0">
                  <div class="text-[14px] font-medium truncate">{opt.label}</div>
                  {#if opt.subtitle}
                    <div class="text-[11.5px] truncate mt-0.5" style="color: var(--text-muted);">{opt.subtitle}</div>
                  {/if}
                </div>
              </div>
              <span
                class="w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-colors"
                style="
                  background: {active ? 'var(--accent)' : 'transparent'};
                  border: 1.5px solid {active ? 'var(--accent)' : 'var(--border-strong)'};
                  color: var(--on-accent);
                "
              >
                {#if active}
                  <Check class="w-3 h-3" strokeWidth={3} />
                {/if}
              </span>
            </button>
          {/each}
        </div>
      </div>
    </div>
  {/if}
</div>
