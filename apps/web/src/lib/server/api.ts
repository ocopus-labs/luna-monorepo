import type { RequestEvent } from '@sveltejs/kit';
import { createStaffAuth, createStaffClient } from '@ocopus/client-core';
import { serverConfig } from './env';

/**
 * Server-side API access for one request. The caller's session cookie is
 * forwarded only to the API origin (`FND-FR-104`), together with the client
 * address so the API's per-IP rate limits see the real caller rather than the
 * web server (the API trusts it only behind its configured proxy).
 */
export function serverApi(event: RequestEvent) {
  const { apiOrigin } = serverConfig();
  const cookie = event.request.headers.get('cookie');
  let clientAddress: string | undefined;
  try {
    clientAddress = event.getClientAddress();
  } catch {
    clientAddress = undefined;
  }
  const headers: Record<string, string> = {
    ...(cookie ? { cookie } : {}),
    ...(clientAddress ? { 'x-forwarded-for': clientAddress } : {}),
  };
  return {
    staff: createStaffClient({ baseUrl: apiOrigin, headers }),
    auth: createStaffAuth({ baseUrl: apiOrigin, headers }),
  };
}
