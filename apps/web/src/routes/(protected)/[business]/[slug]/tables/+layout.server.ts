import { error } from '@sveltejs/kit';
import { tablesAccess } from '$lib/server/tables-access';
import type { LayoutServerLoad } from './$types';

/**
 * The Tables area's gate (PRD 05 §2, TBL-FR-01/-02), resolved on the server
 * from the generated capability map. Deferred or unbacked → 404; a feature,
 * role or plan reason renders its state in the layout. Host view (D1) and the
 * QR print sheet take the whole screen (`shellFocus`), like the till; the
 * floor folds the app rail to icons on tablets (`shellRail`).
 */
export const load: LayoutServerLoad = async ({ parent, url }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { tables: null, shellFocus: false };
  const access = tablesAccess(data.context, data.capabilities);
  if (!access.read && (access.reason === 'deferred' || access.reason === 'unbacked')) {
    error(404, { message: "This page doesn't exist.", kind: 'not-found' });
  }
  const path = url.pathname.replace(/\/+$/, '');
  const focus =
    access.read &&
    ((path.endsWith('/tables/layout') && url.searchParams.get('host') === '1') ||
      path.endsWith('/tables/qr/print'));
  // The floor plan wants the width: below 1280 px the app rail folds to icons (shell `shellRail`).
  const shellRail =
    access.read && path.endsWith('/tables/layout') ? ('compact' as const) : undefined;
  return { tables: access, shellFocus: focus, shellRail };
};
