<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import TillRail from './TillRail.svelte';

  const { Story } = defineMeta({ title: 'Till/TillRail', tags: ['autodocs'] });
</script>

<Story name="Rail">
  {#snippet template()}
    <div class="h-[36rem]">
      <TillRail
        items={[
          { id: 'till', label: 'Till', icon: 'pos', active: true },
          { id: 'tables', label: 'Tables', icon: 'tables', shortcut: 'F4' },
          { id: 'open', label: 'Open orders', icon: 'open-orders', badge: 4, shortcut: 'F6' },
        ]}
        footer={[
          { id: 'keys', label: 'Shortcuts', icon: 'keyboard', shortcut: '?' },
          { id: 'menu', label: 'Menu', icon: 'drag' },
        ]}
      >
        {#snippet brand()}
          <span
            class="flex size-9 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground"
            >C</span
          >
        {/snippet}
      </TillRail>
    </div>
  {/snippet}
</Story>
