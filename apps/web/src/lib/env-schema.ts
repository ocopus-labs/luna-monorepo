import { z } from 'zod';

/**
 * Environment schema (PRD 00 `FND-FR-101`), validated at server start
 * (`hooks.server.ts` `init`). Every variable is documented in `.env.example`.
 * Pure functions so the rules are unit-tested; the `$env` readers live in
 * `env.ts` and `server/env.ts`.
 */

const optionalUrl = z
  .string()
  .trim()
  .transform((v) => v.replace(/\/+$/, ''))
  .refine((v) => v === '' || /^https?:\/\/[^/]+$/.test(v), {
    message: 'must be an origin like https://api.example.com (no path), or empty',
  });

export const publicEnvSchema = z.object({
  /** API origin for browser calls. Empty = same origin (the Vite dev proxy, or a reverse proxy). */
  PUBLIC_API_BASE: optionalUrl.default(''),
  PUBLIC_APP_NAME: z.string().trim().min(1).default('Ocopus'),
  PUBLIC_SUPPORT_EMAIL: z.union([z.literal(''), z.email()]).default(''),
});

export const serverEnvSchema = z.object({
  /**
   * API origin for server-side (SSR) calls. Required when PUBLIC_API_BASE is
   * empty in production, because the server can't call itself through a
   * browser proxy.
   */
  API_ORIGIN: optionalUrl.default(''),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;
export type ServerEnv = z.infer<typeof serverEnvSchema>;

/** Mock flags must never reach a production build (FND-FR-101). */
export const FORBIDDEN_IN_PRODUCTION = ['PUBLIC_AGENT_MOCK', 'PUBLIC_API_MOCK', 'PUBLIC_MOCK_API'];

export function parsePublicEnv(raw: Record<string, string | undefined>): PublicEnv {
  return publicEnvSchema.parse(raw);
}

export function parseServerEnv(raw: Record<string, string | undefined>): ServerEnv {
  return serverEnvSchema.parse(raw);
}

/** The origin SSR uses for API calls. */
export function resolveServerApiOrigin(
  publicEnv: PublicEnv,
  serverEnv: ServerEnv,
  dev: boolean,
): string {
  if (serverEnv.API_ORIGIN) return serverEnv.API_ORIGIN;
  if (publicEnv.PUBLIC_API_BASE) return publicEnv.PUBLIC_API_BASE;
  if (dev) return 'http://localhost:3000';
  throw new Error('Set API_ORIGIN (or PUBLIC_API_BASE) so the server can reach the API.');
}

/** Validate everything at boot; throws with every problem listed. */
export function validateEnv(
  raw: Record<string, string | undefined>,
  options: { production: boolean; dev: boolean },
): { publicEnv: PublicEnv; serverEnv: ServerEnv; apiOrigin: string } {
  if (options.production) {
    const mocks = FORBIDDEN_IN_PRODUCTION.filter(
      (key) => raw[key] !== undefined && raw[key] !== '',
    );
    if (mocks.length)
      throw new Error(`Mock flags are not allowed in production: ${mocks.join(', ')}`);
  }
  const publicEnv = parsePublicEnv(raw);
  const serverEnv = parseServerEnv(raw);
  return {
    publicEnv,
    serverEnv,
    apiOrigin: resolveServerApiOrigin(publicEnv, serverEnv, options.dev),
  };
}
