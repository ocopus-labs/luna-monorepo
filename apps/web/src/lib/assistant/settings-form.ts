import type { AgentSettings, AgentSettingsPatch } from '@ocopus/client-core';
import { ASSISTANT_MAX_DAILY_LIMIT } from '@ocopus/domain/browser';
import { resetDate } from './allowance';

/**
 * Settings › Features › Assistant (assistant brief §5.11, BE-AI-06/10): the
 * form's state, validation and the patch it saves. Pure, so it is unit-tested.
 */

export interface AssistantSettingsForm {
  /** Text of the daily-limit field; blank = no extra limit. */
  dailyLimit: string;
  manager: boolean;
  staff: boolean;
  /** Provider slugs switched on, in the server's order. */
  enabledProviders: string[];
}

export function formFromSettings(s: AgentSettings): AssistantSettingsForm {
  return {
    dailyLimit: s.dailyLimitPerPerson === null ? '' : String(s.dailyLimitPerPerson),
    manager: s.roles.includes('manager'),
    staff: s.roles.includes('staff'),
    enabledProviders: s.providers.filter((p) => p.enabled).map((p) => p.slug),
  };
}

/** The daily limit as a number, null for blank, or an error message. */
export function parseDailyLimit(text: string): { value: number | null } | { error: string } {
  const t = text.trim().replace(/,/g, '');
  if (t === '') return { value: null };
  if (!/^\d+$/.test(t)) return { error: 'Enter a whole number, or leave it blank for no limit.' };
  const n = Number(t);
  if (n < 1) return { error: 'Use at least 1, or leave it blank for no limit.' };
  if (n > ASSISTANT_MAX_DAILY_LIMIT) {
    return { error: `Use ${ASSISTANT_MAX_DAILY_LIMIT.toLocaleString('en-IN')} or fewer.` };
  }
  return { value: n };
}

export interface FormErrors {
  dailyLimit?: string;
  providers?: string;
}

export function validateForm(form: AssistantSettingsForm, providerCount: number): FormErrors {
  const errors: FormErrors = {};
  const limit = parseDailyLimit(form.dailyLimit);
  if ('error' in limit) errors.dailyLimit = limit.error;
  if (providerCount > 0 && form.enabledProviders.length === 0) {
    errors.providers = 'Keep at least one provider on. The assistant needs one to answer.';
  }
  return errors;
}

/** The PUT body: everything the form owns, plus the version it loaded. */
export function patchFromForm(
  form: AssistantSettingsForm,
  settings: AgentSettings,
): AgentSettingsPatch {
  const limit = parseDailyLimit(form.dailyLimit);
  const enabled = new Set(form.enabledProviders);
  return {
    dailyLimitPerPerson: 'value' in limit ? limit.value : settings.dailyLimitPerPerson,
    roles: [
      ...(form.manager ? (['manager'] as const) : []),
      ...(form.staff ? (['staff'] as const) : []),
    ],
    disabledProviders: settings.providers.filter((p) => !enabled.has(p.slug)).map((p) => p.slug),
    expectedVersion: settings.version,
  };
}

/** True when the form differs from what was loaded. */
export function formChanged(form: AssistantSettingsForm, settings: AgentSettings): boolean {
  const base = formFromSettings(settings);
  const limit = parseDailyLimit(form.dailyLimit);
  const limitValue = 'value' in limit ? limit.value : NaN;
  return (
    limitValue !== settings.dailyLimitPerPerson ||
    form.manager !== base.manager ||
    form.staff !== base.staff ||
    [...form.enabledProviders].sort().join() !== [...base.enabledProviders].sort().join()
  );
}

/** The read-only allowance line: "1,000 messages a month on Pro · resets 1 Nov". */
export function allowanceSummary(allowance: AgentSettings['allowance'], timezone: string): string {
  const plan = allowance.planName || 'your plan';
  if (allowance.limit === null) return `Unlimited messages on ${plan}`;
  const n = allowance.limit.toLocaleString('en-IN');
  const when = resetDate(allowance.periodEnd, timezone);
  if (allowance.trial) return `${n} messages for the trial · ends ${when}`;
  return `${n} messages a month on ${plan} · resets ${when}`;
}

/** "4 of 6 people have acknowledged it". */
export function acknowledgedLine(consent: AgentSettings['consent']): string {
  if (consent.people === 0) return 'Nobody can use the assistant yet.';
  const verb = consent.acknowledged === 1 ? 'has' : 'have';
  return `${consent.acknowledged} of ${consent.people} ${consent.people === 1 ? 'person' : 'people'} ${verb} acknowledged it`;
}
