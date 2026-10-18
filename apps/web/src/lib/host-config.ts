import { publicEnv } from '$lib/env';
import type { HostConfig } from '$lib/hosts';

/** This deploy's guest and app origins (PR D1, `$lib/hosts`). Universal. */
export function hostConfig(): HostConfig {
  const env = publicEnv();
  return { guestOrigin: env.PUBLIC_GUEST_ORIGIN, appOrigin: env.PUBLIC_APP_ORIGIN };
}
