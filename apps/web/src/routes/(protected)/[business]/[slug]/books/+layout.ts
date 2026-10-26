import { booksAccess } from '$lib/access/finance-access';
import type { LayoutLoad } from './$types';

/** RX-30: the Books gate (`books.*`), from the caller's capability set. */
export const load: LayoutLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { books: null };
  return { books: booksAccess(data.capabilities) };
};
