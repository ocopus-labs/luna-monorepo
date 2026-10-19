<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { CopyButton, SegmentedControl } from '@ocopus/ui';
  import { KEY_PLACEHOLDER, MCP_CLIENTS, mcpSnippet, type McpClient } from './present';

  /**
   * An MCP config snippet for one client (§5.12). Outside the reveal dialog
   * the key is always `<YOUR_KEY>`; inside it, the real key appears only
   * while the caller has chosen to show it.
   */
  interface Props {
    url: string;
    serverName: string;
    /** The real key, only from the reveal dialog with "Show" on. */
    secret?: string | null;
    client?: McpClient;
    label?: string;
    /** Shorter code box (inside the reveal dialog). */
    compact?: boolean;
  }

  let {
    url,
    serverName,
    secret = null,
    client = $bindable('claude'),
    label: labelProp,
    compact = false,
  }: Props = $props();

  const label = $derived(labelProp ?? m.settings_keys_mcp_client());
  const snippet = $derived(mcpSnippet(client, url, secret ?? KEY_PLACEHOLDER, serverName));
  const hint = $derived(
    client === 'claude'
      ? m.settings_keys_mcp_hint_claude()
      : client === 'cursor'
        ? m.settings_keys_mcp_hint_cursor()
        : m.settings_keys_mcp_hint_other(),
  );
</script>

<div class="flex min-w-0 flex-col gap-3">
  <SegmentedControl
    options={MCP_CLIENTS}
    value={client}
    onValueChange={(v) => (client = v as McpClient)}
    aria-label={label}
    class="self-start"
  />
  <p class="text-sm text-muted-foreground">{hint}</p>
  <div class="relative min-w-0 rounded-lg border bg-muted/50">
    <!-- A scrollable region must take focus so keyboard users can scroll it (axe scrollable-region-focusable). -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <pre
      tabindex="0"
      role="region"
      aria-label={m.settings_keys_mcp_config({ label })}
      class="{compact
        ? 'max-h-40'
        : 'max-h-72'} overflow-auto p-3 pr-24 font-mono text-[0.8125rem] leading-5 text-foreground"
      data-testid="mcp-snippet"><code>{snippet}</code></pre>
    <CopyButton
      value={snippet}
      label={m.common_copy()}
      aria-label={m.settings_keys_copy_snippet()}
      variant="outline"
      size="sm"
      class="absolute top-2 right-2"
    />
  </div>
</div>
