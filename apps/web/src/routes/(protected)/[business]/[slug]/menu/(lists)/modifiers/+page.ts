import { error } from '@sveltejs/kit';
import type { PageLoad } from './$types';

/** The library exists only where items can link groups (CAT-FR-33, BE-43). */
export const load: PageLoad = async ({ parent }) => {
  const { catalog } = await parent();
  if (!catalog?.modifierLibrary) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
};
