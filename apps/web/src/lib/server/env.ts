import { dev } from '$app/environment';
import { env as privateEnv } from '$env/dynamic/private';
import { env as publicRaw } from '$env/dynamic/public';
import { validateEnv } from '$lib/env-schema';

let validated: ReturnType<typeof validateEnv> | undefined;

/** Validate once at boot (`init` hook); later calls reuse the result. */
export function serverConfig(): ReturnType<typeof validateEnv> {
  validated ??= validateEnv(
    { ...privateEnv, ...publicRaw },
    { production: !dev && privateEnv.NODE_ENV === 'production', dev },
  );
  return validated;
}
