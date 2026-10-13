import { assistantAccess } from '$lib/access/assistant-access';
import type { LayoutLoad } from './$types';

/**
 * The assistant's gate (PRD 15 AI-FR-01), from the caller's capability set. A refused role, feature or plan renders its state without the
 * browser ever calling `/agent/status`. Allowed: the page takes the plane
 * as a workspace (`shellFlush`) and scrolls its own columns.
 */
export const load: LayoutLoad = async ({ parent }) => {
  const data = await parent();
  if (data.outcome !== 'ok') return { assistant: null, shellFlush: false };
  const access = assistantAccess(data.context, data.capabilities);
  return { assistant: access, shellFlush: access.allowed };
};
