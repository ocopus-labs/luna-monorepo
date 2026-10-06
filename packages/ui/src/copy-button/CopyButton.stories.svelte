<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import CopyButton from './CopyButton.svelte';

  const { Story } = defineMeta({
    title: 'Actions/CopyButton',
    component: CopyButton,
    tags: ['autodocs'],
  });
</script>

<Story name="Default" args={{ value: 'JBSW Y3DP EHPK 3PXP', label: 'Copy key' }} />
<Story name="Ghost" args={{ value: 'AAAAA-BBBBB', label: 'Copy codes', variant: 'ghost' }} />
