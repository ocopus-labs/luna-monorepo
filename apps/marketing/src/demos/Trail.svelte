<script lang="ts">
  import { reveal, service } from './service.svelte';

  /**
   * M4's order path: when an order leaves the counter or a guest's phone, a
   * small strip shows it travel to the kitchen and its table turn "ordered".
   * The dashed line draws with stroke-dashoffset (reduced motion: drawn).
   */
  let dismissed = $state<number | null>(null);
  const trail = $derived(service.trail && service.trail.kot !== dismissed ? service.trail : null);
  const fromLabel = $derived(trail?.from === 'guest' ? 'Guest QR' : 'Counter');
  const tableLabel = $derived(trail?.table ? `${trail.table} ordered` : 'Takeaway');
</script>

{#if trail}
  <div class="trail" data-phase="night" role="status">
    <p class="trail-title">KOT #{trail.kot}{trail.step === 'bumped' ? ' · complete' : ''}</p>
    <svg class="trail-path" viewBox="0 0 220 12" aria-hidden="true" focusable="false">
      {#key trail.kot}
        <line x1="8" y1="6" x2="212" y2="6" class="trail-line" />
      {/key}
      <circle cx="8" cy="6" r="5" />
      <circle cx="110" cy="6" r="5" />
      <circle cx="212" cy="6" r="5" />
    </svg>
    <ol class="trail-steps">
      <li>{fromLabel}</li>
      <li>
        <a href="#beat-kds" onclick={(e) => { e.preventDefault(); reveal('beat-kds'); }}>Kitchen</a>
      </li>
      <li>
        {#if trail.table}
          <a href="#beat-tables" onclick={(e) => { e.preventDefault(); reveal('beat-tables'); }}>{tableLabel}</a>
        {:else}
          {tableLabel}
        {/if}
      </li>
    </ol>
    <button type="button" class="trail-x" aria-label="Hide the order path" onclick={() => (dismissed = trail.kot)}>×</button>
  </div>
{/if}
