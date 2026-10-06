import { env } from '$env/dynamic/public';
import { parsePublicEnv, type PublicEnv } from './env-schema';

let cached: PublicEnv | undefined;

/** Validated `PUBLIC_*` variables (runtime values, so one image serves every environment). */
export function publicEnv(): PublicEnv {
  cached ??= parsePublicEnv(env);
  return cached;
}
