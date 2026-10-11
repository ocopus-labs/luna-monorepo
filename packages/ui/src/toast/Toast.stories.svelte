<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Toaster from './Toaster.svelte';
  import { toast } from './toast.svelte';
  import Button from '../button/Button.svelte';

  const { Story } = defineMeta({ title: 'Feedback/Toast', component: Toaster, tags: ['autodocs'] });
</script>

<Story name="Host">
  {#snippet template()}
    <div class="flex flex-wrap gap-2">
      <Button variant="outline" onclick={() => toast.success('Menu published')}>Success</Button>
      <Button variant="outline" onclick={() => toast.info('Sync started')}>Info</Button>
      <Button
        variant="outline"
        onclick={() => toast.warning('Printer offline', { description: 'KOTs are queued.' })}
      >
        Warning
      </Button>
      <Button
        variant="outline"
        onclick={() =>
          toast.error('Refund failed', {
            description: 'The gateway refused the refund.',
            action: { label: 'View order', onClick: () => {} },
          })}
      >
        Error
      </Button>
      <Button
        variant="outline"
        onclick={() =>
          toast.info('New version available', {
            description: 'Reload to update. Takes a second.',
            duration: 0,
            action: { label: 'Reload', onClick: () => {}, style: 'button' },
            dismissLabel: 'Later',
            placement: 'top',
          })}
      >
        Decision
      </Button>
    </div>
    <Toaster />
  {/snippet}
</Story>
