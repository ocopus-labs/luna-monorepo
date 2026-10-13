import { z } from 'zod';

/**
 * WhatsApp configuration (WA-02). Every variable is optional: with none set,
 * WhatsApp is **off** (summaries go by email, adding a WhatsApp recipient is
 * 503 `WHATSAPP_UNAVAILABLE`). Read per call so tests can set the env.
 *
 * | Env | Meaning |
 * |---|---|
 * | `WHATSAPP_PHONE_NUMBER_ID` | The platform sender's phone number id (Meta › WhatsApp › API setup). |
 * | `WHATSAPP_ACCESS_TOKEN` | A system-user token with `whatsapp_business_messaging`. Never logged. |
 * | `WHATSAPP_APP_SECRET` | The Meta app secret: verifies `X-Hub-Signature-256` on `POST /webhook/whatsapp`. Without it every webhook is refused. |
 * | `WHATSAPP_VERIFY_TOKEN` | The string Meta echoes in the `GET /webhook/whatsapp` subscribe challenge. |
 * | `WHATSAPP_GRAPH_VERSION` | Graph API version, default `v23.0`. |
 * | `WHATSAPP_PROVIDER` | `meta` (default when the two sending vars are set), `fake` (dev/e2e, refused in production) or `off`. |
 * | `WHATSAPP_DASHBOARD_URL` | Base for the "Open dashboard" button (default `FRONTEND_URL`). |
 *
 * Meta is enabled only when both `WHATSAPP_PHONE_NUMBER_ID` and
 * `WHATSAPP_ACCESS_TOKEN` are set; a half-configured server stays off and
 * says so at boot (`whatsappBootProblems`), never echoing a value.
 */

const optionalString = z
  .string()
  .trim()
  .transform((v) => (v === '' ? undefined : v))
  .optional();

const WhatsappEnvSchema = z.object({
  WHATSAPP_PHONE_NUMBER_ID: optionalString.pipe(
    z
      .string()
      .regex(/^\d{5,20}$/, 'must be the numeric phone number id')
      .optional(),
  ),
  WHATSAPP_ACCESS_TOKEN: optionalString.pipe(z.string().min(20).optional()),
  WHATSAPP_APP_SECRET: optionalString.pipe(z.string().min(16).optional()),
  WHATSAPP_VERIFY_TOKEN: optionalString.pipe(z.string().min(8).optional()),
  WHATSAPP_GRAPH_VERSION: optionalString.pipe(
    z
      .string()
      .regex(/^v\d{1,3}\.\d$/, 'must look like v23.0')
      .optional(),
  ),
  WHATSAPP_PROVIDER: optionalString.pipe(
    z.enum(['meta', 'fake', 'off']).optional(),
  ),
  WHATSAPP_DASHBOARD_URL: optionalString.pipe(z.url().optional()),
  NODE_ENV: optionalString,
  FRONTEND_URL: optionalString,
});

export interface WhatsappConfig {
  provider: 'meta' | 'fake' | 'off';
  phoneNumberId: string | null;
  /** Never logged. */
  accessToken: string | null;
  appSecret: string | null;
  verifyToken: string | null;
  graphVersion: string;
  /** Origin the "Open dashboard" button and email links point at. */
  dashboardUrl: string;
  /** Problems found, as sentences without values (boot log). */
  problems: string[];
}

export function readWhatsappConfig(
  env: NodeJS.ProcessEnv = process.env,
): WhatsappConfig {
  const problems: string[] = [];
  const parsed = WhatsappEnvSchema.safeParse(env);
  const e = parsed.success
    ? parsed.data
    : ({} as z.infer<typeof WhatsappEnvSchema>);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems.push(`${issue.path.join('.')} ${issue.message}; it is ignored`);
    }
    // Keep the well-formed values: re-read each key on its own.
    for (const key of Object.keys(WhatsappEnvSchema.shape) as Array<
      keyof typeof WhatsappEnvSchema.shape
    >) {
      const one = WhatsappEnvSchema.shape[key].safeParse(env[key]);
      if (one.success) (e as Record<string, unknown>)[key] = one.data;
    }
  }
  const production = e.NODE_ENV === 'production';
  const canSend = !!e.WHATSAPP_PHONE_NUMBER_ID && !!e.WHATSAPP_ACCESS_TOKEN;
  let provider: WhatsappConfig['provider'] =
    e.WHATSAPP_PROVIDER ?? (canSend ? 'meta' : 'off');
  // The fake logs codes and figures: development and test only.
  const devOrTest = e.NODE_ENV === 'development' || e.NODE_ENV === 'test';
  if (provider === 'fake' && (production || !devOrTest)) {
    problems.push(
      'WHATSAPP_PROVIDER=fake is only for development and test; WhatsApp is off',
    );
    provider = 'off';
  }
  if (provider === 'meta' && !canSend) {
    problems.push(
      'WHATSAPP_PROVIDER=meta needs WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN; WhatsApp is off',
    );
    provider = 'off';
  }
  if (provider === 'meta' && !e.WHATSAPP_APP_SECRET) {
    problems.push(
      'WHATSAPP_APP_SECRET is not set: delivery statuses and STOP replies will be refused',
    );
  }
  const frontend = (e.FRONTEND_URL ?? 'http://localhost:5173')
    .split(',')[0]
    .trim();
  return {
    provider,
    phoneNumberId: e.WHATSAPP_PHONE_NUMBER_ID ?? null,
    accessToken: e.WHATSAPP_ACCESS_TOKEN ?? null,
    appSecret: e.WHATSAPP_APP_SECRET ?? null,
    verifyToken: e.WHATSAPP_VERIFY_TOKEN ?? null,
    graphVersion: e.WHATSAPP_GRAPH_VERSION ?? 'v23.0',
    dashboardUrl: (e.WHATSAPP_DASHBOARD_URL ?? frontend).replace(/\/+$/, ''),
    problems,
  };
}
