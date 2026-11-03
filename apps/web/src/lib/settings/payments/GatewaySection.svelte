<script lang="ts">
  import {
    ApiError,
    checkGatewayKey,
    deleteCredential,
    formatDate,
    saveCredential,
    settingsKeys,
    toPresentedError,
    verifyCredential,
    webhookUrl,
    type GatewayReadinessView,
    type MaskedCredential,
  } from '@ocopus/client-core';
  import {
    BUSINESS_GATEWAY_LABELS,
    GATEWAY_WEBHOOK_EVENTS,
    type BusinessGateway,
  } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Badge,
    Button,
    ConfirmDialog,
    CopyButton,
    FormSkeleton,
    Icon,
    Input,
    PasswordInput,
    SegmentedControl,
    SettingRow,
    SettingsGroup,
    Switch,
    toast,
    type BadgeTone,
  } from '@ocopus/ui';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import type { SettingsWorkspace } from '$lib/settings/context.svelte';
  import { gatewayIssueText } from '$lib/settings/money-labels';
  import { SectionForm, type PageForms } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';

  /**
   * One payment gateway (PRD 16 SET-FR-18..22, settings-brief §4.5) as a
   * settings group (UI-4f): status, the key form (secrets write-only: a saved
   * secret is only ever "Saved ••••1234", never shown; the mode follows the
   * keys, D14), the webhook address, Verify and Delete. Raw event names stay
   * in the footnote, where the owner copies them from. Last write wins
   * (BE-SET-14).
   */
  interface Props {
    ws: SettingsWorkspace;
    forms: PageForms;
    provider: BusinessGateway;
    credential: MaskedCredential | null;
    gateway: GatewayReadinessView | null;
    /** The public API origin webhooks are sent to; '' when unknown (production without PUBLIC_BACKEND_URL). */
    origin: string;
    /** True when the origin is this app's own address (development fallback). */
    originIsDevFallback: boolean;
    refetch: () => Promise<unknown>;
  }

  let { ws, forms, provider, credential, gateway, origin, originIsDevFallback, refetch }: Props =
    $props();

  interface Draft {
    enabled: boolean;
    mode: 'test' | 'live';
    publicKey: string;
    secretKey: string;
    webhookSecret: string;
  }

  // The provider never changes for a mounted section.
  // svelte-ignore state_referenced_locally
  const name = BUSINESS_GATEWAY_LABELS[provider];
  // svelte-ignore state_referenced_locally
  const publicField = provider === 'razorpay' ? 'keyId' : 'publishableKey';
  const publicLabel = $derived(
    provider === 'razorpay' ? m.settings_pay_gw_key_id() : m.settings_pay_gw_publishable(),
  );
  const editable = $derived(ws.access.sections.credentials.write);

  const toDraft = (c: MaskedCredential): Draft => ({
    enabled: c.enabled && c.source === 'business',
    mode: c.mode,
    publicKey: provider === 'razorpay' ? c.keyId : c.publishableKey,
    secretKey: '',
    webhookSecret: '',
  });

  let modeNote = $state<string | null>(null);

  function keyErrors(d: Draft): Record<string, string> {
    const e: Record<string, string> = {};
    const checks: [keyof Draft, 'keyId' | 'publishableKey' | 'secretKey' | 'webhookSecret'][] = [
      ['publicKey', publicField],
      ['secretKey', 'secretKey'],
      ['webhookSecret', 'webhookSecret'],
    ];
    for (const [key, field] of checks) {
      const r = checkGatewayKey(provider, field, String(d[key]), d.mode);
      if (r.kind === 'error') e[key] = r.message;
    }
    return e;
  }

  // svelte-ignore state_referenced_locally
  const form = forms.add(
    new SectionForm<Draft>({
      label: name,
      seed: () => (credential ? toDraft(credential) : null),
      editable: () => editable,
      validate: (d) => {
        const e = keyErrors(d);
        if (d.enabled) {
          if (provider === 'razorpay' && !d.publicKey.trim())
            e.publicKey = m.settings_pay_gw_err_key_id();
          if (!credential?.hasSecretKey && !d.secretKey.trim())
            e.secretKey = m.settings_pay_gw_err_secret({ name });
        }
        return e;
      },
      save: async (d) => {
        const base = credential ? toDraft(credential) : null;
        await saveCredential(ws.client, ws.businessId, provider, {
          enabled: d.enabled,
          mode: d.mode,
          ...(d.publicKey.trim() !== (base?.publicKey ?? '')
            ? { [publicField]: d.publicKey.trim() }
            : {}),
          ...(d.secretKey.trim() ? { secretKey: d.secretKey.trim() } : {}),
          ...(d.webhookSecret.trim() ? { webhookSecret: d.webhookSecret.trim() } : {}),
        });
        modeNote = null;
        await ws.queryClient.invalidateQueries({ queryKey: settingsKeys.readiness(ws.businessId) });
        const fresh = (await refetch()) as { data?: MaskedCredential[] } | undefined;
        const next = fresh?.data?.find((c) => c.provider === provider) ?? credential;
        return next ? toDraft(next) : d;
      },
      refetch,
      fieldFor: (error: ApiError) => {
        if (error.code === 'CREDENTIAL_MODE_MISMATCH') return 'mode';
        if (error.code === 'CREDENTIAL_KEY_INVALID') {
          const f = (error.details as { field?: string } | undefined)?.field;
          return f === 'keyId' || f === 'publishableKey' ? 'publicKey' : (f ?? null);
        }
        return null;
      },
    }),
  );

  /** A pasted key for the other mode switches the mode and says so (D14). */
  function onKey(field: 'keyId' | 'publishableKey' | 'secretKey', value: string) {
    if (!form.draft) return;
    const r = checkGatewayKey(provider, field, value, form.draft.mode);
    if (r.kind === 'mode') {
      form.draft.mode = r.keyMode;
      modeNote =
        r.keyMode === 'live'
          ? m.settings_pay_gw_switched_live()
          : m.settings_pay_gw_switched_test();
    }
  }

  const status = $derived.by((): { tone: BadgeTone; label: string } => {
    if (!gateway || gateway.source === 'none')
      return { tone: 'neutral', label: m.settings_pay_gw_not_connected() };
    if (!gateway.ready) return { tone: 'warning', label: m.settings_rail_needs_attention() };
    if (gateway.issues.includes('test_mode'))
      return { tone: 'info', label: m.settings_pay_gw_test_mode() };
    return { tone: 'success', label: m.settings_pay_gw_connected() };
  });

  const issues = $derived(
    (gateway?.issues ?? []).filter((i) => i !== 'not_configured').map((i) => gatewayIssueText(i)),
  );

  let verifying = $state(false);
  let verifyResult = $state<{ ok: boolean; text: string } | null>(null);
  async function verify() {
    verifying = true;
    verifyResult = null;
    try {
      const r = await verifyCredential(ws.client, ws.businessId, provider);
      verifyResult = r.success
        ? { ok: true, text: m.settings_pay_gw_verify_ok({ name }) }
        : { ok: false, text: r.error ?? m.settings_pay_gw_verify_refused() };
      await refetch();
      await ws.queryClient.invalidateQueries({ queryKey: settingsKeys.readiness(ws.businessId) });
    } catch (error) {
      verifyResult = { ok: false, text: toPresentedError(error).message };
    } finally {
      verifying = false;
    }
  }

  let confirmDelete = $state(false);
  let deleting = $state(false);
  async function remove() {
    deleting = true;
    try {
      await deleteCredential(ws.client, ws.businessId, provider);
      confirmDelete = false;
      toast.success(m.settings_pay_gw_deleted({ name }));
      await ws.queryClient.invalidateQueries({ queryKey: settingsKeys.readiness(ws.businessId) });
      await form.reload();
    } catch (error) {
      toast.error(toPresentedError(error).message);
    } finally {
      deleting = false;
    }
  }

  const hook = $derived(origin ? webhookUrl(origin, provider, ws.businessId) : '');
  const errs = $derived(form.visibleErrors);
  const isBusiness = $derived(credential?.source === 'business');
  /** The key's prefix follows the chosen mode (`rzp_test_…` in Test). */
  const keyPlaceholder = $derived(
    `${provider === 'razorpay' ? 'rzp' : 'pk'}_${form.draft?.mode ?? credential?.mode ?? 'live'}_…`,
  );
  const statusLine = $derived(
    [
      credential?.lastVerifiedAt
        ? m.settings_pay_gw_verified_on({
            date: formatDate(credential.lastVerifiedAt, { timeZone: ws.timezone }),
          })
        : '',
      ...issues,
    ]
      .filter(Boolean)
      .join(' · '),
  );
  const eventNames = $derived(GATEWAY_WEBHOOK_EVENTS[provider].map((e) => e.event));
  const savedSecret = $derived(
    credential?.secretKeyLastFour
      ? m.settings_pay_gw_saved_last4({ last4: credential.secretKeyLastFour })
      : credential?.hasSecretKey
        ? m.settings_pay_gw_saved()
        : m.settings_not_set(),
  );
</script>

{#snippet eventsNote()}
  {m.set_u4m_gw_events_names({ name, events: eventNames.join(', ') })}
{/snippet}

{#snippet text(value: string)}
  <span class="text-sm font-medium text-foreground tabular-nums">{value}</span>
{/snippet}

<SettingsGroup
  id="gateway-{provider}"
  title={name}
  description={provider === 'razorpay'
    ? m.set_u4m_gw_desc_razorpay()
    : m.settings_pay_gw_desc_stripe()}
  footnote={credential ? eventsNote : undefined}
>
  {#if !credential}
    <FormSkeleton rows={3} />
  {:else}
    <SettingRow label={m.settings_pay_gw_status()} description={statusLine || undefined}>
      {#snippet control()}
        <Badge tone={status.tone} data-testid="gateway-status-{provider}">{status.label}</Badge>
      {/snippet}
    </SettingRow>

    {#if !editable || !form.draft}
      <SettingRow label={m.settings_pay_gw_take_with({ name })}>
        {#snippet control()}{@render text(
            credential.enabled ? m.settings_on() : m.settings_off(),
          )}{/snippet}
      </SettingRow>
      <SettingRow label={m.settings_pay_gw_mode()}>
        {#snippet control()}{@render text(
            credential.mode === 'live' ? m.settings_pay_gw_live() : m.settings_pay_gw_test(),
          )}{/snippet}
      </SettingRow>
      <SettingRow label={publicLabel}>
        {#snippet control()}
          <span class="font-mono text-sm break-all text-foreground"
            >{(provider === 'razorpay' ? credential.keyId : credential.publishableKey) ||
              m.settings_not_set()}</span
          >
        {/snippet}
      </SettingRow>
      <SettingRow label={m.settings_pay_gw_secret_key()}>
        {#snippet control()}{@render text(savedSecret)}{/snippet}
      </SettingRow>
      <SettingRow label={m.settings_pay_gw_webhook_secret()}>
        {#snippet control()}{@render text(
            credential.hasWebhookSecret ? m.settings_pay_gw_saved() : m.settings_not_set(),
          )}{/snippet}
      </SettingRow>
      <div class="py-4 last:pb-0">
        <ReadOnlyNote text={m.settings_pay_gw_owners_keys()} />
      </div>
    {:else}
      {#if form.conflict}<div class="py-4"><ConflictAlert {form} /></div>{/if}
      <SettingRow
        label={m.settings_pay_gw_take_with({ name })}
        description={m.settings_pay_gw_off_keeps()}
      >
        {#snippet control()}<Switch bind:checked={form.draft!.enabled} />{/snippet}
      </SettingRow>
      <SettingRow
        label={m.settings_pay_gw_mode()}
        description={modeNote ?? m.settings_pay_gw_mode_hint()}
        error={errs.mode}
      >
        {#snippet control()}
          <SegmentedControl
            options={[
              { value: 'test', label: m.settings_pay_gw_test() },
              { value: 'live', label: m.settings_pay_gw_live() },
            ]}
            bind:value={form.draft!.mode}
          />
        {/snippet}
      </SettingRow>
      <SettingRow layout="stacked" label={publicLabel} error={errs.publicKey}>
        {#snippet control()}
          <Input
            bind:value={form.draft!.publicKey}
            placeholder={keyPlaceholder}
            autocomplete="off"
            spellcheck="false"
            class="w-full font-mono"
            oninput={(e) => onKey(publicField, (e.currentTarget as HTMLInputElement).value)}
          />
        {/snippet}
      </SettingRow>
      <SettingRow
        layout="stacked"
        label={provider === 'razorpay'
          ? m.settings_pay_gw_key_secret()
          : m.settings_pay_gw_secret_key()}
        description={credential.source === 'business' && credential.hasSecretKey
          ? credential.secretKeyLastFour
            ? m.settings_pay_gw_saved_replace_last4({ last4: credential.secretKeyLastFour })
            : m.settings_pay_gw_saved_replace()
          : m.settings_pay_gw_shown_once({ name })}
        error={errs.secretKey}
      >
        {#snippet control()}
          <PasswordInput
            bind:value={form.draft!.secretKey}
            autocomplete="off"
            placeholder={credential.hasSecretKey ? '••••••••' : ''}
            oninput={(e) => onKey('secretKey', (e.currentTarget as HTMLInputElement).value)}
          />
        {/snippet}
      </SettingRow>
      <SettingRow
        layout="stacked"
        label={m.settings_pay_gw_webhook_signing()}
        description={credential.source === 'business' && credential.hasWebhookSecret
          ? m.settings_pay_gw_saved_replace()
          : provider === 'stripe'
            ? m.settings_pay_gw_never_confirmed_stripe()
            : m.settings_pay_gw_never_confirmed()}
        error={errs.webhookSecret}
      >
        {#snippet control()}
          <PasswordInput bind:value={form.draft!.webhookSecret} autocomplete="off" />
        {/snippet}
      </SettingRow>
    {/if}

    <div
      class="flex min-h-12 flex-col gap-2 py-4 last:pb-0"
      data-testid="webhook-panel-{provider}"
    >
      <span class="text-sm font-medium text-foreground">{m.set_u4m_gw_webhook_address()}</span>
      <p class="text-[0.8125rem] leading-5 text-pretty text-muted-foreground">
        {hook ? m.set_u4m_gw_webhook_how({ name }) : m.set_u4m_gw_no_address({ name })}
      </p>
      {#if hook}
        <div class="flex flex-col items-start gap-2">
          <code
            class="block w-full rounded-lg border bg-muted px-3 py-2.5 font-mono text-xs break-all text-foreground"
            data-testid="webhook-url-{provider}">{hook}</code
          >
          <CopyButton
            value={hook}
            label={m.common_copy()}
            aria-label={m.settings_pay_gw_copy_aria({ name })}
            size="sm"
            variant="outline"
          />
        </div>
        {#if originIsDevFallback && import.meta.env.DEV}
          <p class="text-xs text-muted-foreground">{m.set_u4m_gw_dev_address()}</p>
        {/if}
      {/if}
    </div>

    {#if isBusiness && (ws.access.credentialsVerify || ws.access.credentialsDelete)}
        <SettingRow
          label={m.set_u4m_gw_check()}
          description={verifyResult?.ok ? verifyResult.text : m.set_u4m_gw_check_desc({ name })}
          error={verifyResult && !verifyResult.ok ? verifyResult.text : null}
        >
          {#snippet control()}
            <span class="flex flex-wrap items-center justify-end gap-2">
              {#if ws.access.credentialsVerify}
                <Button
                  variant="outline"
                  size="sm"
                  loading={verifying}
                  onclick={verify}
                  disabled={form.dirty}
                >
                  {#if verifyResult?.ok}<Icon name="check-circle" size={16} />{/if}
                  {m.settings_pay_gw_verify()}</Button
                >
              {/if}
              {#if ws.access.credentialsDelete}
                <Button
                  variant="destructive-ghost"
                  size="sm"
                  onclick={() => (confirmDelete = true)}>{m.settings_pay_gw_delete()}</Button
                >
              {/if}
            </span>
          {/snippet}
        </SettingRow>
    {/if}
  {/if}
</SettingsGroup>

<ConfirmDialog
  bind:open={confirmDelete}
  title={m.settings_pay_gw_delete_q({ name })}
  description={m.set_u4m_gw_delete_desc({ name })}
  confirmLabel={m.settings_pay_gw_delete()}
  tone="destructive"
  busy={deleting}
  onConfirm={remove}
/>
