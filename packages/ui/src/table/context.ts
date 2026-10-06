import { getContext, setContext } from 'svelte';

export interface TableContext {
  readonly rowNavigation: boolean;
}

const KEY = Symbol('ocopus-ui-table');

export function setTableContext(context: TableContext): void {
  setContext(KEY, context);
}

export function getTableContext(): TableContext | undefined {
  return getContext<TableContext | undefined>(KEY);
}
