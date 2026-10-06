import type { Component, ComponentProps, Snippet } from 'svelte';

/**
 * Cell and header rendering for column defs (the `flexRender` equivalent).
 * A column's `cell` / `header` may return a string or number, or one of
 * these configs; `<FlexRender>` renders them.
 *
 * ```ts
 * cell: ({ row }) => renderSnippet(priceCell, row.original),
 * cell: ({ row }) => renderComponent(Badge, { tone: 'success' }),
 * ```
 */
export class RenderSnippetConfig<TArgs> {
  constructor(
    readonly snippet: Snippet<[TArgs]>,
    readonly args: TArgs,
  ) {}
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class RenderComponentConfig<TComponent extends Component<any>> {
  constructor(
    readonly component: TComponent,
    readonly props: ComponentProps<TComponent> | Record<string, never> = {},
  ) {}
}

export function renderSnippet<TArgs>(snippet: Snippet<[TArgs]>, args: TArgs) {
  return new RenderSnippetConfig(snippet, args);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function renderComponent<TComponent extends Component<any>>(
  component: TComponent,
  props: ComponentProps<TComponent>,
) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new RenderComponentConfig(component as any, props as any);
}
