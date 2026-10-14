<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import ActivityList from '../activity-list/ActivityList.svelte';
  import ConfirmDialog from '../confirm-dialog/ConfirmDialog.svelte';
  import ConnectionIndicator from '../connection-indicator/ConnectionIndicator.svelte';
  import NumberBoard from '../number-board/NumberBoard.svelte';
  import PageTabs from '../page-tabs/PageTabs.svelte';
  import SoundGate from '../sound-gate/SoundGate.svelte';
  import StatStrip from './StatStrip.svelte';

  const { Story } = defineMeta({ title: 'Orders/Primitives', tags: ['autodocs'] });
</script>

<Story name="Page tabs and live">
  {#snippet template()}
    <div class="flex flex-col gap-4 border-b">
      <div class="flex gap-2">
        <ConnectionIndicator state="live" />
        <ConnectionIndicator state="reconnecting" pollSeconds={15} />
        <ConnectionIndicator state="offline" />
        <ConnectionIndicator state="offline" saved="Offline · saved 10:42" />
      </div>
      <PageTabs
        label="Orders"
        tabs={[
          { href: '#', label: 'Overview', current: true },
          { href: '#open', label: 'Open', count: 14 },
          { href: '#approval', label: 'Approval', count: 3, attention: true },
          { href: '#history', label: 'History' },
          { href: '#completed', label: 'Completed' },
        ]}
      />
    </div>
  {/snippet}
</Story>

<Story name="Stat strip">
  {#snippet template()}
    <StatStrip
      stats={[
        {
          id: 'a',
          label: 'Orders today',
          value: '42',
          delta: { text: '+4 vs yesterday', tone: 'success', direction: 'up' },
        },
        { id: 'b', label: 'In the kitchen', value: '9' },
        { id: 'c', label: 'Waiting approval', value: '3', href: '#', hrefLabel: 'View' },
        { id: 'd', label: 'Net revenue · completed', value: null, onRetry: () => {} },
      ]}
    />
  {/snippet}
</Story>

<Story name="Activity">
  {#snippet template()}
    <ActivityList
      entries={[
        { id: '1', time: '12:58 pm', at: '', text: 'Ravi marked Masala dosa ready' },
        {
          id: '2',
          time: '12:55 pm',
          at: '',
          text: 'Meera refunded ₹70.00 in cash',
          detail: 'Wrong item',
          emphasis: true,
        },
        { id: '3', time: '12:41 pm', at: '', text: 'Ravi sent the order to the kitchen' },
      ]}
    />
  {/snippet}
</Story>

<Story name="Hall board">
  {#snippet template()}
    <div class="dark flex h-[32rem] bg-background">
      <NumberBoard
        preparing={[
          { id: '1', label: 'C2D4' },
          { id: '2', label: '6E93' },
          { id: '3', label: 'A1B0' },
        ]}
        ready={[
          { id: '4', label: '9F21', fresh: true },
          { id: '5', label: '4C11' },
        ]}
        pickedUp={[
          { id: '6', label: '12' },
          { id: '7', label: '9' },
        ]}
      />
    </div>
  {/snippet}
</Story>

<Story name="Public order board (TV)">
  {#snippet template()}
    <div class="dark flex h-[36rem] bg-background">
      <NumberBoard
        scale="kiosk"
        preparing={[
          { id: '1', label: '42' },
          { id: '2', label: '43' },
          { id: '3', label: '47' },
        ]}
        ready={[
          { id: '4', label: '38' },
          { id: '5', label: '41', fresh: true },
        ]}
        callout="41"
        emptyPreparing="Nothing preparing"
        emptyReady="Nothing ready yet"
      />
    </div>
  {/snippet}
</Story>

<Story name="Public order board (phone, stale)">
  {#snippet template()}
    <div class="flex w-[23.4375rem] flex-col bg-background">
      <NumberBoard
        scale="phone"
        orientation="stacked"
        dimmed
        preparing={[
          { id: '1', label: '42' },
          { id: '2', label: '43' },
        ]}
        ready={[]}
        emptyPreparing="Nothing preparing"
        emptyReady="Nothing ready yet"
      />
    </div>
  {/snippet}
</Story>

<Story name="Sound and confirm">
  {#snippet template()}
    <div class="flex flex-col items-start gap-4">
      <SoundGate state="blocked" muted={false} onEnable={() => {}} onToggleMute={() => {}} />
      <SoundGate state="ready" muted={false} onEnable={() => {}} onToggleMute={() => {}} />
      <ConfirmDialog
        open={false}
        title="Complete with ₹540.00 due?"
        confirmLabel="Complete unpaid"
        onConfirm={() => {}}
      />
    </div>
  {/snippet}
</Story>
