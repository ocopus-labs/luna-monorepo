<script lang="ts">
  import { acknowledgeAgentConsent } from '@ocopus/client-core';
  import Disclosure from './Disclosure.svelte';
  import { assistantWorkspace } from './workspace.svelte';

  /**
   * The disclosure while this user has not acknowledged the current version
   * for this business (BE-AI-03, D18). Written to the server, never kept per
   * device; on success the block goes and focus moves to the composer.
   */
  interface Props {
    onDone?: () => void;
  }

  let { onDone }: Props = $props();
  const ws = assistantWorkspace();
  const ready = $derived(ws.status?.ready === true ? ws.status : null);
  const consent = $derived(ready?.consent ?? null);
  const providerLabels = $derived(ready?.providers.map((p) => p.label) ?? []);

  let saving = $state(false);
  let failed = $state(false);
  async function acknowledge() {
    if (!consent) return;
    saving = true;
    failed = false;
    try {
      await acknowledgeAgentConsent(ws.client, ws.businessId, {
        version: consent.version,
        providers: consent.providers,
      });
      await ws.refreshStatus();
      queueMicrotask(() => onDone?.());
    } catch (cause) {
      // A new version or provider list: re-read and show the new text.
      if ((cause as { code?: string }).code === 'CONSENT_VERSION_MISMATCH')
        await ws.refreshStatus();
      else failed = true;
    } finally {
      saving = false;
    }
  }
</script>

{#if consent?.required}
  <Disclosure {providerLabels} {saving} {failed} onAcknowledge={acknowledge} />
{/if}
