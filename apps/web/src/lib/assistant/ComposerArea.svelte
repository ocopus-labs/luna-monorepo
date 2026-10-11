<script lang="ts">
  import type { AgentError } from '@ocopus/client-core';
  import { Button, Composer, Icon } from '@ocopus/ui';
  import { composerNotice, stateForCode } from './states';
  import { allowanceAudience, allowanceView, blockForQuotaError } from './allowance';
  import { assistantWorkspace } from './workspace.svelte';

  /**
   * The composer and everything that gates it (assistant brief §5.1, §5.4,
   * §5.5, §5.8): disabled until the disclosure is acknowledged (the
   * disclosure itself sits at the end of the page body), the read-only line in
   * grace, "N actions waiting for you", rate-limit countdown, offline, and the
   * provider-down line in the composer's place. The footnote is always last.
   *
   * The allowance (§7.4, D6, D12): hidden under 80 %; from 80 % one warning
   * line above the composer; at 100 % (the business's month, or this
   * person's day) the composer is replaced by a bordered line with the reset
   * date. Messages, never money; staff never see the business numbers.
   */
  interface Props {
    value?: string;
    streaming?: boolean;
    /** Unanswered approvals in the trailing turn. */
    waiting?: number;
    /** The last refused send, for its code-specific line. */
    error?: AgentError | null;
    ref?: HTMLTextAreaElement | null;
    onSend: () => void;
    onStop?: () => void;
  }

  let {
    value = $bindable(''),
    streaming = false,
    waiting = 0,
    error = null,
    ref = $bindable(null),
    onSend,
    onStop,
  }: Props = $props();

  const ws = assistantWorkspace();
  const status = $derived(ws.status);
  const ready = $derived(status?.ready === true ? status : null);
  const consent = $derived(ready?.consent ?? null);

  // ── rate limit countdown (§5.8) ──
  let now = $state(Date.now());
  let limitedUntil = $state<number | null>(null);
  $effect(() => {
    if (error?.code === 'RATE_LIMITED') {
      limitedUntil = Date.now() + (error.retryAfterSeconds ?? 10) * 1000;
    }
  });
  $effect(() => {
    if (limitedUntil === null) return;
    const timer = setInterval(() => {
      now = Date.now();
      if (limitedUntil !== null && now >= limitedUntil) limitedUntil = null;
    }, 1000);
    return () => clearInterval(timer);
  });
  const limited = $derived(limitedUntil !== null && limitedUntil > now);
  const limitNotice = $derived(
    limited
      ? composerNotice('RATE_LIMITED', {
          retryInSeconds: Math.ceil(((limitedUntil ?? now) - now) / 1000),
        })
      : null,
  );
  const codeNotice = $derived(
    error && error.code !== 'RATE_LIMITED' ? composerNotice(error.code, {}) : null,
  );

  // A refusal that means status changed (consent, provider, tools, the
  // allowance): re-read it.
  const STATUS_CODES = [
    'CONSENT_REQUIRED',
    'NO_PROVIDER',
    'NO_TOOLS',
    'NO_APPROVAL_SECRET',
    'QUOTA_EXCEEDED',
  ];
  $effect(() => {
    if (error && STATUS_CODES.includes(error.code)) void ws.refreshStatus();
  });
  const HANDLED = [...STATUS_CODES, 'RATE_LIMITED', 'QUOTA_EXCEEDED', 'TURN_TOO_LARGE'];
  const otherError = $derived(
    error && !HANDLED.includes(error.code)
      ? stateForCode(error.code, {
          canManage: ws.canManage,
          tenant: ws.tenant,
          businessName: ws.businessName,
          supportEmail: ws.supportEmail,
        })
      : null,
  );

  // ── the allowance (§7.4) ──
  const allowanceCtx = $derived({
    audience: allowanceAudience(ws.role, ws.canManage),
    timezone: ws.timezone,
    tenant: ws.tenant,
  });
  const allowance = $derived(allowanceView(ready?.quota ?? null, allowanceCtx));
  // A refusal can arrive before status has caught up (a concurrent send took
  // the last message): the error's own scope and reset carry the same line.
  // Only until status has a quota of its own: after that, status decides,
  // so a refusal from before midnight (or before the owner raised the limit)
  // does not keep the composer replaced.
  const quotaBlock = $derived(
    allowance.block ?? (error && !ready?.quota ? blockForQuotaError(error, allowanceCtx) : null),
  );

  const consentNeeded = $derived(consent?.required === true);
  const disabledReason = $derived(
    !ws.online
      ? "You're offline"
      : consentNeeded
        ? 'Read the notice above to start'
        : waiting > 0
          ? 'Answer the actions above first'
          : limited
            ? (limitNotice?.reason ?? null)
            : null,
  );
  const blocked = $derived(status && !status.ready ? status : null);
  const blockedState = $derived(
    blocked
      ? stateForCode(blocked.code, {
          canManage: ws.canManage,
          tenant: ws.tenant,
          businessName: ws.businessName,
          supportEmail: ws.supportEmail,
        })
      : null,
  );
  let retrying = $state(false);
  async function retryStatus() {
    retrying = true;
    try {
      await ws.refreshStatus();
    } finally {
      retrying = false;
    }
  }
</script>

<!-- A container: the same composer sits in the full page and the 400 px panel. -->
<div class="@container flex flex-col gap-3" data-testid="composer-area">
  {#if blockedState}
    <div
      class="flex flex-col gap-3 rounded-xl border px-4 py-3 @lg:flex-row @lg:items-center @lg:justify-between"
      role="status"
      data-testid="composer-blocked"
      data-code={blockedState.code}
    >
      <div class="flex items-start gap-3">
        <Icon name={blockedState.icon} size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
        <div class="flex flex-col gap-0.5">
          <p class="text-sm font-medium text-foreground">{blockedState.title}</p>
          <p class="text-sm text-muted-foreground">{blockedState.body}</p>
        </div>
      </div>
      {#if blockedState.retry}
        <Button variant="outline" size="sm" loading={retrying} onclick={retryStatus}>Retry</Button>
      {:else if blockedState.action}
        <Button variant="outline" size="sm" href={blockedState.action.href}
          >{blockedState.action.label}</Button
        >
      {/if}
    </div>
  {:else if quotaBlock}
    <div
      class="flex flex-col gap-3 rounded-xl border px-4 py-3 @lg:flex-row @lg:items-center @lg:justify-between"
      role="status"
      data-testid="allowance-block"
      data-scope={quotaBlock.scope}
    >
      <div class="flex items-start gap-3">
        <Icon name="time" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
        <div class="flex flex-col gap-0.5">
          <p class="text-sm font-medium text-foreground">{quotaBlock.title}</p>
          <p class="text-sm text-muted-foreground">{quotaBlock.body}</p>
        </div>
      </div>
      {#if quotaBlock.action}
        <Button variant="outline" size="sm" href={quotaBlock.action.href}
          >{quotaBlock.action.label}</Button
        >
      {/if}
    </div>
  {:else}
    <Composer
      bind:value
      bind:ref
      {streaming}
      {disabledReason}
      onSend={() => onSend()}
      onStop={() => onStop?.()}
    >
      {#snippet above()}
        {#if ready?.writes === 'grace_readonly'}
          <div
            class="flex items-start gap-2 px-1 text-sm text-warning-soft-foreground"
            data-testid="grace-line"
          >
            <Icon name="warning" size={16} class="mt-0.5" />
            <p>
              Billing is overdue, so the assistant can only read. Changes are paused.
              {#if ws.canManage}<Button
                  variant="link"
                  size="sm"
                  class="h-auto px-0 align-baseline text-foreground underline"
                  href={`${ws.tenant}/settings/billing`}>Update billing</Button
                >{/if}
            </p>
          </div>
        {/if}
        {#if waiting > 0}
          <p class="px-1 text-sm font-medium text-foreground" data-testid="waiting-line">
            {waiting === 1 ? '1 action is' : `${waiting} actions are`} waiting for you
          </p>
        {/if}
        {#if allowance.line}
          <p
            class="flex items-center gap-1.5 px-1 text-sm text-warning-soft-foreground"
            role="status"
            data-testid="allowance-line"
            data-scope={allowance.line.scope}
          >
            <Icon name="time" size={16} />{allowance.line.text}
          </p>
        {/if}
        {#if limitNotice?.line}
          <p
            class="px-1 text-sm text-warning-soft-foreground"
            role="status"
            data-testid="rate-line"
          >
            {limitNotice.line}
          </p>
        {:else if codeNotice?.line}
          <p class="px-1 text-sm text-warning-soft-foreground" role="status">{codeNotice.line}</p>
        {:else if otherError}
          <p class="px-1 text-sm text-destructive" role="alert" data-testid="send-error">
            {otherError.title}. {otherError.body}
            <span class="text-xs text-muted-foreground">Code {otherError.code}</span>
          </p>
        {/if}
      {/snippet}
    </Composer>
  {/if}
  <p class="px-1 text-[0.8125rem] text-muted-foreground">
    Assistant can make mistakes. It always asks before changing anything.
  </p>
</div>
