<script lang="ts">
  import { Table } from '../table';
  import { cn } from '../utils';
  import { parseMarkdown, type Inline } from './markdown';

  /**
   * An assistant answer as text on the page surface (assistant brief §4.1,
   * §5.0): body size, 68ch measure, tabular numbers. The markdown subset is
   * parsed into tokens (`markdown.ts`), never into HTML. While `streaming`, a
   * static 2 px caret sits at the end; it never blinks.
   */
  interface Props {
    text: string;
    streaming?: boolean;
    /** Origin links must match; defaults to the page's own. */
    origin?: string | null;
    class?: string;
  }

  let { text, streaming = false, origin, class: className }: Props = $props();

  const resolvedOrigin = $derived(
    origin !== undefined ? origin : typeof window !== 'undefined' ? window.location.origin : null,
  );
  const blocks = $derived(parseMarkdown(text, resolvedOrigin));
  const lastKind = $derived(blocks.at(-1)?.kind);
</script>

{#snippet inline(tokens: Inline[])}
  {#each tokens as token, i (i)}
    {#if token.kind === 'text'}{token.text}{:else if token.kind === 'strong'}<strong
        class="font-semibold">{@render inline(token.children)}</strong
      >{:else if token.kind === 'em'}<em>{@render inline(token.children)}</em
      >{:else if token.kind === 'code'}<code
        class="rounded bg-muted px-1 py-0.5 font-mono text-[0.875em]">{token.text}</code
      >{:else if token.kind === 'link'}<a
        href={token.href}
        class="font-medium text-foreground underline underline-offset-4 hover:decoration-2"
        >{@render inline(token.children)}</a
      >{/if}
  {/each}
{/snippet}

{#snippet caret()}
  <span
    class="ml-0.5 inline-block h-[1.1em] w-0.5 translate-y-[0.15em] bg-foreground"
    aria-hidden="true"
    data-testid="streaming-caret"
  ></span>
{/snippet}

<div
  class={cn(
    'flex max-w-[68ch] flex-col gap-3 text-[1rem] leading-6 text-foreground tabular-nums md:text-[0.9375rem]',
    className,
  )}
>
  {#each blocks as block, b (b)}
    {@const last = b === blocks.length - 1}
    {#if block.kind === 'paragraph'}
      <p class="text-pretty">
        {@render inline(block.inline)}{#if streaming && last}{@render caret()}{/if}
      </p>
    {:else if block.kind === 'heading'}
      <p class="font-semibold">{@render inline(block.inline)}</p>
    {:else if block.kind === 'list'}
      <svelte:element
        this={block.ordered ? 'ol' : 'ul'}
        class={cn('flex flex-col gap-1 pl-5', block.ordered ? 'list-decimal' : 'list-disc')}
      >
        {#each block.items as item, i (i)}
          <li class="pl-1 marker:text-muted-foreground">
            {@render inline(
              item,
            )}{#if streaming && last && i === block.items.length - 1}{@render caret()}{/if}
          </li>
        {/each}
      </svelte:element>
    {:else if block.kind === 'code'}
      <pre class="overflow-x-auto rounded-lg bg-muted px-3 py-2 font-mono text-sm leading-5"><code
          >{block.text}</code
        ></pre>
    {:else if block.kind === 'table'}
      <Table.Root label="Table in the answer" class="-mx-1">
        <Table.Header>
          <Table.Row>
            {#each block.header as head, c (c)}
              <Table.Head numeric={block.numeric[c]}>{@render inline(head)}</Table.Head>
            {/each}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each block.rows as row, r (r)}
            <Table.Row>
              {#each row as cell, c (c)}
                <Table.Cell numeric={block.numeric[c]}>{@render inline(cell)}</Table.Cell>
              {/each}
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    {/if}
  {:else}
    {#if streaming}<p>{@render caret()}</p>{/if}
  {/each}
  {#if streaming && lastKind && lastKind !== 'paragraph' && lastKind !== 'list'}
    <p>{@render caret()}</p>
  {/if}
</div>
