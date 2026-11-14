<script lang="ts">
  import type { OptionDraft } from '@ocopus/validation';
  import SizesEditor from '../SizesEditor.svelte';

  interface Props {
    price?: string;
    sizes?: OptionDraft[];
    eachSize?: boolean;
  }
  let {
    price: initialPrice = '',
    sizes: initialSizes = [],
    eachSize: initialEach = true,
  }: Props = $props();

  // svelte-ignore state_referenced_locally
  let price = $state(initialPrice);
  // svelte-ignore state_referenced_locally
  let sizes = $state(initialSizes);
  // svelte-ignore state_referenced_locally
  let eachSize = $state(initialEach);
</script>

<SizesEditor
  bind:price
  bind:sizes
  currency="INR"
  {eachSize}
  onEachSizeChange={(on) => (eachSize = on)}
/>
<output data-testid="draft">{JSON.stringify({ price, prices: sizes.map((s) => s.price) })}</output>
