<script lang="ts" generics="TContext">
  import { RenderComponentConfig, RenderSnippetConfig } from './render';

  /**
   * Renders a column def's `header` / `cell` / `aggregatedCell`: a plain value,
   * a function of the context, a snippet config or a component config.
   */
  interface Props {
    content: unknown;
    context: TContext;
  }

  let { content, context }: Props = $props();
  const result = $derived(
    typeof content === 'function' ? (content as (c: TContext) => unknown)(context) : content,
  );
</script>

{#if result instanceof RenderSnippetConfig}
  {@render result.snippet(result.args)}
{:else if result instanceof RenderComponentConfig}
  {@const Component = result.component}
  <Component {...result.props} />
{:else if result !== null && result !== undefined && result !== ''}
  {String(result)}
{/if}
