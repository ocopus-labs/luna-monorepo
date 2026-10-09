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
  } from '@ocopus/domain';
  import {
    Badge,
    Button,
    ConfirmDialog,
    CopyButton,
    Field,
    Icon,
    Input,
    PasswordInput,
    SegmentedControl,
    Switch,
    toast,
    type BadgeTone,
  } from '@ocopus/ui';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import ConflictAlert from '$lib/settings/ConflictAlert.svelte';
  import type { SettingsWorkspace } from '$lib/settings/context.svelte';
  import FormSkeleton from '$lib/settings/FormSkeleton.svelte';
  import { SectionForm, type PageForms } from '$lib/settings/form.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import ReadOnlyRow from '$lib/settings/ReadOnlyRow.svelte';

  /**
   * One payment gateway (PRD 16 SET-FR-18..22, settings-brief §4.5): status,
   * the key form (secrets write-only, mode follows the keys, D14), Verify,
   * Delete and the webhook setup panel. Last write wins (BE-SET-14).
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
  // svelte-ignore state_referenced_locally
  const publicLabel = provider === 'razorpay' ? 'Key ID' : 'Publishable key';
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
            e.publicKey = 'Paste the key ID to turn Razorpay on.';
          if (!credential?.hasSecretKey && !d.secretKey.trim())
            e.secretKey = `Paste the secret key to turn ${name} on.`;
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
      modeNote = `Switched to ${r.keyMode === 'live' ? 'Live' : 'Test'}: that is a ${r.keyMode} key.`;
    }
  }

  const status = $derived.by((): { tone: BadgeTone; label: string } => {
    if (!gateway || gateway.source === 'none') return { tone: 'neutral', label: 'Not connected' };
    if (gateway.source === 'platform') return { tone: 'info', label: 'Platform payments' };
    if (!gateway.ready) return { tone: 'warning', label: 'Needs attention' };
    if (gateway.issues.includes('test_mode')) return { tone: 'info', label: 'Test mode' };
    return { tone: 'success', label: 'Connected' };
  });

  const issueText: Record<string, string> = {
    disabled: 'Switched off',
    secret_missing: 'Secret key missing',
    webhook_secret_missing: "Webhook secret missing, so payments won't be confirmed",
    test_mode: "Test mode: real payments won't be taken",
    not_verified: 'Not verified yet',
  };
  const issues = $derived(
    (gateway?.issues ?? []).filter((i) => i !== 'not_configured').map((i) => issueText[i] ?? i),
  );

  let verifying = $state(false);
  let verifyResult = $state<{ ok: boolean; text: string } | null>(null);
  async function verify() {
    verifying = true;
    verifyResult = null;
    try {
      const r = await verifyCredential(ws.client, ws.businessId, provider);
      verifyResult = r.success
        ? { ok: true, text: `${name} accepted the keys.` }
        : { ok: false, text: r.error ?? 'The gateway refused the keys.' };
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
      toast.success(`${name} keys deleted`);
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
</script>

<SettingsBlock
  id="gateway-{provider}"
  title={name}
  description={provider === 'razorpay'
    ? 'Cards, UPI and netbanking for online and QR orders, settled into your Razorpay account.'
    : 'Card payments settled into your Stripe account.'}
>
  {#snippet aside()}
    <Badge tone={status.tone} data-testid="gateway-status-{provider}">{status.label}</Badge>
  {/snippet}

  {#if !credential}
    <FormSkeleton rows={3} />
  {:else}
    {#if issues.length > 0 || credential.lastVerifiedAt}
      <ul class="flex flex-col gap-1 text-sm text-muted-foreground">
        {#if credential.lastVerifiedAt}
          <li>Verified {formatDate(credential.lastVerifiedAt, { timeZone: ws.timezone })}</li>
        {/if}
        {#each issues as issue (issue)}<li>{issue}</li>{/each}
      </ul>
    {/if}

    {#if credential.source === 'platform'}
      <ReadOnlyRow
        label="Platform payments"
        value="This business takes payments on the platform's {name} account."
        hint="Add your own keys to settle into your own account."
      />
    {/if}

    {#if !editable || !form.draft}
      <div class="grid gap-x-8 gap-y-3 sm:grid-cols-2">
        <ReadOnlyRow label="Status" value={credential.enabled ? 'On' : 'Off'} />
        <ReadOnlyRow label="Mode" value={credential.mode === 'live' ? 'Live' : 'Test'} />
        <ReadOnlyRow
          label={publicLabel}
          value={provider === 'razorpay' ? credential.keyId : credential.publishableKey}
        />
        <ReadOnlyRow
          label="Secret key"
          value={credential.secretKeyLastFour
            ? `Saved ••••${credential.secretKeyLastFour}`
            : credential.hasSecretKey
              ? 'Saved'
              : ''}
        />
        <ReadOnlyRow label="Webhook secret" value={credential.hasWebhookSecret ? 'Saved' : ''} />
      </div>
      <ReadOnlyNote text="Only owners can change gateway keys." />
    {:else}
      <ConflictAlert {form} />
      <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <Field.Label>Take payments with {name}</Field.Label>
          <Field.Description>Off keeps the keys but stops using them.</Field.Description>
        </div>
        <Switch bind:checked={form.draft.enabled} class="mt-0.5" />
      </Field.Root>

      <Field.Root invalid={!!errs.mode}>
        <Field.Label>Mode</Field.Label>
        <SegmentedControl
          options={[
            { value: 'test', label: 'Test' },
            { value: 'live', label: 'Live' },
          ]}
          bind:value={form.draft.mode}
          class="self-start"
        />
        <Field.Description
          >{modeNote ??
            'Test keys take no real money. Use Live keys to take payments.'}</Field.Description
        >
        <Field.Error message={errs.mode} />
      </Field.Root>

      <Field.Root invalid={!!errs.publicKey}>
        <Field.Label>{publicLabel}</Field.Label>
        <Input
          bind:value={form.draft.publicKey}
          placeholder={provider === 'razorpay' ? 'rzp_live_…' : 'pk_live_…'}
          autocomplete="off"
          spellcheck="false"
          class="font-mono"
          oninput={(e) => onKey(publicField, (e.currentTarget as HTMLInputElement).value)}
        />
        <Field.Error message={errs.publicKey} />
      </Field.Root>

      <Field.Root invalid={!!errs.secretKey}>
        <Field.Label>{provider === 'razorpay' ? 'Key secret' : 'Secret key'}</Field.Label>
        <PasswordInput
          bind:value={form.draft.secretKey}
          autocomplete="off"
          placeholder={credential.hasSecretKey ? '••••••••' : ''}
          oninput={(e) => onKey('secretKey', (e.currentTarget as HTMLInputElement).value)}
        />
        <Field.Description>
          {#if credential.source === 'business' && credential.hasSecretKey}
            Saved{credential.secretKeyLastFour ? ` ••••${credential.secretKeyLastFour}` : ''}, paste
            a new one to replace it.
          {:else}
            Shown once in your {name} dashboard. We store it encrypted and never show it again.
          {/if}
        </Field.Description>
        <Field.Error message={errs.secretKey} />
      </Field.Root>

      <Field.Root invalid={!!errs.webhookSecret}>
        <Field.Label>Webhook signing secret</Field.Label>
        <PasswordInput bind:value={form.draft.webhookSecret} autocomplete="off" />
        <Field.Description>
          {#if credential.source === 'business' && credential.hasWebhookSecret}
            Saved, paste a new one to replace it.
          {:else}
            Without it, payments are never confirmed{provider === 'stripe'
              ? ': Stripe payments only settle by webhook'
              : ''}.
          {/if}
        </Field.Description>
        <Field.Error message={errs.webhookSecret} />
      </Field.Root>
    {/if}

    <div class="flex flex-col gap-3 border-t pt-5" data-testid="webhook-panel-{provider}">
      <p class="text-sm font-medium text-foreground">Webhook</p>
      <p class="text-sm leading-6 text-muted-foreground">
        In your {name} dashboard, add a webhook to this address, subscribe to the events below and paste
        its signing secret above.
      </p>
      {#if hook}
        <div class="flex flex-col items-start gap-2">
          <code
            class="block w-full rounded-lg border bg-muted px-3 py-2.5 font-mono text-xs break-all text-foreground"
            data-testid="webhook-url-{provider}">{hook}</code
          >
          <CopyButton
            value={hook}
            label="Copy"
            aria-label="Copy the {name} webhook address"
            size="sm"
            variant="outline"
          />
        </div>
        {#if originIsDevFallback && import.meta.env.DEV}
          <p class="text-xs text-muted-foreground">
            Development address (set PUBLIC_BACKEND_URL in production).
          </p>
        {/if}
      {:else}
        <p class="text-sm text-warning-soft-foreground" role="status">
          The webhook address isn't available yet. Contact support to set it up.
        </p>
      {/if}
      <ul class="flex flex-wrap gap-2" aria-label="Events to subscribe to">
        {#each GATEWAY_WEBHOOK_EVENTS[provider] as e (e.event)}
          <li>
            <Badge tone={e.settles ? 'primary' : 'outline'}
              ><span class="font-mono">{e.event}</span>{e.settles ? '' : ' · optional'}</Badge
            >
          </li>
        {/each}
      </ul>
    </div>

    {#if ws.access.credentialsVerify || (ws.access.credentialsDelete && isBusiness)}
      <div class="flex flex-wrap items-center gap-2">
        {#if ws.access.credentialsVerify && credential.source !== 'none'}
          <Button
            variant="outline"
            size="sm"
            loading={verifying}
            onclick={verify}
            disabled={form.dirty}>Verify keys</Button
          >
        {/if}
        {#if ws.access.credentialsDelete && isBusiness}
          <Button variant="destructive-ghost" size="sm" onclick={() => (confirmDelete = true)}
            >Delete keys</Button
          >
        {/if}
        {#if verifyResult}
          <p
            class="text-sm {verifyResult.ok ? 'text-success-soft-foreground' : 'text-destructive'}"
            role="status"
          >
            <Icon
              name={verifyResult.ok ? 'check-circle' : 'x-circle'}
              size={16}
              class="mr-1 inline align-[-3px]"
            />{verifyResult.text}
          </p>
        {/if}
      </div>
    {/if}
  {/if}
</SettingsBlock>

<ConfirmDialog
  bind:open={confirmDelete}
  title="Delete the {name} keys?"
  description="Online payments and prepaid QR orders will stop working for this business."
  confirmLabel="Delete keys"
  tone="destructive"
  busy={deleting}
  onConfirm={remove}
/>
