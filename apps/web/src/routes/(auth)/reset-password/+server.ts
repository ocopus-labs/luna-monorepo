import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/**
 * PRD 01 AUTH-FR-13: reset links (`?token=…`, `?error=INVALID_TOKEN`) are
 * retired; send the user to the email-code reset with a notice. The token is
 * dropped, never forwarded.
 */
export const GET: RequestHandler = () => {
  redirect(303, '/forgot-password?notice=link-retired');
};
