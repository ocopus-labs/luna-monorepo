<script lang="ts">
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
    label = 'MCP client',
    compact = false,
  }: Props = $props();

  const snippet = $derived(mcpSnippet(client, url, secret ?? KEY_PLACEHOLDER, serverName));
  const hint = $derived(
    client === 'claude'
      ? 'Add this to claude_desktop_config.json, then restart Claude Desktop.'
      : client === 'cursor'
        ? 'Add this to .cursor/mcp.json in your project, or to Cursor’s global MCP settings.'
        : 'Any client that speaks MCP over Streamable HTTP. Send the key as a bearer token.',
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
      aria-label="{label} config"
      class="{compact
        ? 'max-h-40'
        : 'max-h-72'} overflow-auto p-3 pr-24 font-mono text-[0.8125rem] leading-5 text-foreground"
      data-testid="mcp-snippet"><code>{snippet}</code></pre>
    <CopyButton
      value={snippet}
      label="Copy"
      aria-label="Copy snippet"
      variant="outline"
      size="sm"
      class="absolute top-2 right-2"
    />
  </div>
</div>
