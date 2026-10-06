import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** PRD 01 AUTH-FR-13: the old spelling is a permanent redirect to the canonical route. */
export const GET: RequestHandler = ({ url }) => {
  redirect(301, `/forgot-password${url.search}`);
};
