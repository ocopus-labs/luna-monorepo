import { publicEnv } from '$lib/env';

/**
 * Is the API answering (OFF-04)? A cheap unauthenticated `GET /health/live`
 * (outside the `/api/v1` prefix), no cache, 4 s timeout. Any HTTP answer
 * under 500 counts: the server is reachable even if unhealthy.
 */
export async function probeApi(): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4_000);
  try {
    const res = await fetch(`${publicEnv().PUBLIC_API_BASE}/health/live`, {
      cache: 'no-store',
      credentials: 'omit',
      signal: ctrl.signal,
    });
    return res.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
