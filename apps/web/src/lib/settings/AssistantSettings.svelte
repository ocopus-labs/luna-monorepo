<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    ApiError,
    agentKeys,
    fetchAgentSettings,
    toPresentedError,
    updateAgentSettings,
    type AgentSettings,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { assistantDisclosure } from '@ocopus/domain/browser';
  import { Alert, Button, Checkbox, Field, Icon, Input, Skeleton, Switch, toast } from '@ocopus/ui';
  import SectionError from './SectionError.svelte';
  import SettingsBlock from './SettingsBlock.svelte';
  import { settingsWorkspace } from './context.svelte';
  import {
    acknowledgedLine,
    allowanceSummary,
    formChanged,
    formFromSettings,
    patchFromForm,
    validateForm,
    type AssistantSettingsForm,
  } from '$lib/assistant/settings-form';

  /**
   * Settings › Features › Assistant (assistant brief §5.11, ai16; BE-AI-06,
   * BE-AI-10). Owners only, and only while the assistant is on: the plan's
   * allowance (read-only), the per-person daily limit, which roles may use
   * it, provider opt-outs and the disclosure with its acknowledgement count.
   * Messages, never money (D12).
   */
  const ws = settingsWorkspace();

  const query = createQuery(() => ({
    queryKey: agentKeys.settings(ws.businessId),
    queryFn: () => fetchAgentSettings(ws.client, ws.businessId),
    staleTime: 0,
  }));

  let form = $state<AssistantSettingsForm | null>(null);
  let loadedVersion = -1;
  // Adopt the server's copy when it first loads and after every save or
  // reload (a new version), never while the owner is mid-edit.
  $effect(() => {
    const s = query.data;
    if (s && s.version !== loadedVersion) {
      loadedVersion = s.version;
      form = formFromSettings(s);
    }
  });

  const settings = $derived(query.data ?? null);
  let attempted = $state(false);
  const errors = $derived(form && settings ? validateForm(form, settings.providers.length) : {});
  const changed = $derived(!!form && !!settings && formChanged(form, settings));
  let saving = $state(false);
  let conflict = $state(false);
  let saveError = $state<string | null>(null);

  const enabledLabels = $derived(
    settings && form
      ? settings.providers
          .filter((p) => form!.enabledProviders.includes(p.slug))
          .map((p) => p.label)
      : [],
  );
  const savedLabels = $derived(
    settings?.providers.filter((p) => p.enabled).map((p) => p.label) ?? [],
  );
  const disclosure = $derived(assistantDisclosure(savedLabels));

  function setProvider(slug: string, on: boolean) {
    if (!form || !settings) return;
    const current = form.enabledProviders;
    form.enabledProviders = settings.providers
      .map((p) => p.slug)
      .filter((s) => (s === slug ? on : current.includes(s)));
  }

  async function save() {
    if (!form || !settings) return;
    attempted = true;
    if (Object.keys(errors).length) return;
    saving = true;
    conflict = false;
    saveError = null;
    try {
      const next: AgentSettings = await updateAgentSettings(
        ws.client,
        ws.businessId,
        patchFromForm(form, settings),
      );
      ws.queryClient.setQueryData(agentKeys.settings(ws.businessId), next);
      // Status (providers, consent) and the meter read these settings.
      void ws.queryClient.invalidateQueries({ queryKey: agentKeys.status(ws.businessId) });
      attempted = false;
      toast.success(m.settings_assistant_saved());
    } catch (error) {
      if (error instanceof ApiError && error.code === 'SETTINGS_CONFLICT') conflict = true;
      else saveError = toPresentedError(error).message;
    } finally {
      saving = false;
    }
  }

  async function reload() {
    conflict = false;
    loadedVersion = -1;
    await query.refetch();
  }

  function reset() {
    if (settings) form = formFromSettings(settings);
    attempted = false;
    saveError = null;
  }
</script>

<SettingsBlock
  id="assistant"
  title={m.settings_feature_ai_assistant()}
  description={m.settings_assistant_desc()}
>
  {#if query.isError}
    <SectionError
      what={m.settings_assistant_noun()}
      message={toPresentedError(query.error).message}
      onRetry={() => query.refetch()}
      retrying={query.isFetching}
    />
  {:else if !settings || !form}
    <div
      class="flex flex-col divide-y border-y"
      aria-busy="true"
      data-testid="assistant-settings-loading"
    >
      <span class="sr-only">{m.settings_assistant_loading()}</span>
      {#each [0, 1, 2, 3] as i (i)}
        <div class="flex flex-col gap-2 py-4" aria-hidden="true">
          <Skeleton class="h-4 w-40" />
          <Skeleton class="h-4 w-72 max-w-full" />
        </div>
      {/each}
    </div>
  {:else}
    <div class="flex flex-col divide-y border-y" data-testid="assistant-settings">
      <!-- Monthly allowance (read-only, from the plan) -->
      <div class="flex flex-col gap-1 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div class="flex min-w-0 flex-col gap-0.5">
          <span class="text-sm font-medium text-foreground">{m.settings_assistant_allowance()}</span
          >
          <span class="text-sm leading-6 text-muted-foreground" data-testid="assistant-allowance">
            {allowanceSummary(settings.allowance, ws.timezone)}
          </span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          class="self-start"
          href={`${ws.tenant}/settings/assistant-usage`}
        >
          {m.settings_rail_assistant_usage()}
          <Icon name="arrow-right" size={16} />
        </Button>
      </div>

      <!-- Daily limit per person -->
      <div class="py-4">
        <Field.Root class="max-w-sm">
          <Field.Label>{m.settings_assistant_daily_limit()}</Field.Label>
          <Field.Description>
            {m.settings_assistant_daily_limit_hint()}
          </Field.Description>
          <Input
            bind:value={form.dailyLimit}
            inputmode="numeric"
            placeholder={m.settings_assistant_no_limit()}
            class="max-w-40"
            data-testid="assistant-daily-limit"
          />
          {#if attempted && errors.dailyLimit}<Field.Error>{errors.dailyLimit}</Field.Error>{/if}
        </Field.Root>
      </div>

      <!-- Who can use it -->
      <fieldset class="flex flex-col gap-2 py-4">
        <legend class="text-sm font-medium text-foreground">{m.settings_assistant_who()}</legend>
        <p class="text-sm leading-6 text-muted-foreground">
          {m.settings_assistant_who_hint()}
        </p>
        <div class="flex flex-wrap gap-x-8 gap-y-1">
          <Field.Root orientation="horizontal" class="min-h-11 items-center gap-2">
            <Checkbox bind:checked={form.manager} data-testid="assistant-role-manager" />
            <Field.Label class="text-sm font-normal">{m.settings_assistant_managers()}</Field.Label>
          </Field.Root>
          <Field.Root orientation="horizontal" class="min-h-11 items-center gap-2">
            <Checkbox bind:checked={form.staff} data-testid="assistant-role-staff" />
            <Field.Label class="text-sm font-normal">{m.settings_assistant_staff()}</Field.Label>
          </Field.Root>
        </div>
      </fieldset>

      <!-- Providers (D19) -->
      {#if settings.providers.length}
        <div class="flex flex-col gap-1 py-4">
          <span class="text-sm font-medium text-foreground" id="assistant-providers"
            >{m.settings_assistant_services()}</span
          >
          <p class="text-sm leading-6 text-pretty text-muted-foreground">
            {m.settings_assistant_services_hint()}
          </p>
          <ul class="mt-1 flex flex-col divide-y" aria-labelledby="assistant-providers">
            {#each settings.providers as p (p.slug)}
              {@const on = form.enabledProviders.includes(p.slug)}
              {@const last = on && form.enabledProviders.length === 1}
              <li class="flex min-h-12 items-center justify-between gap-6 py-2">
                <span class="text-sm text-foreground" id="provider-{p.slug}">{p.label}</span>
                <Switch
                  checked={on}
                  onCheckedChange={(v: boolean) => setProvider(p.slug, v)}
                  disabled={last}
                  aria-labelledby="provider-{p.slug}"
                  aria-describedby={last ? 'assistant-provider-last' : undefined}
                />
              </li>
            {/each}
          </ul>
          {#if form.enabledProviders.length === 1}
            <p id="assistant-provider-last" class="text-sm text-muted-foreground">
              {m.settings_assistant_last_service()}
            </p>
          {/if}
          {#if attempted && errors.providers}
            <p class="text-sm font-medium text-destructive" role="alert">{errors.providers}</p>
          {/if}
        </div>
      {/if}

      <!-- Disclosure (read-only) -->
      <div class="flex flex-col gap-2 py-4" data-testid="assistant-disclosure">
        <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <span class="text-sm font-medium text-foreground">{m.settings_assistant_agree()}</span>
          <span class="text-sm text-muted-foreground" data-testid="assistant-acknowledged">
            {acknowledgedLine(settings.consent)}
          </span>
        </div>
        {#each disclosure.body as paragraph, i (i)}
          <p class="max-w-prose text-sm leading-6 text-pretty text-muted-foreground">{paragraph}</p>
        {/each}
        {#if enabledLabels.join() !== savedLabels.join()}
          <p class="text-sm text-muted-foreground">
            {m.settings_assistant_after_save({
              list: enabledLabels.join(', ') || m.settings_assistant_no_services(),
            })}
          </p>
        {/if}
      </div>
    </div>

    {#if conflict}
      <Alert tone="warning" title={m.settings_assistant_conflict_title()}>
        {m.settings_assistant_conflict_body()}
        {#snippet actions()}
          <Button variant="outline" size="sm" onclick={reload}>{m.common_reload()}</Button>
        {/snippet}
      </Alert>
    {/if}
    {#if saveError}<p class="text-sm font-medium text-destructive" role="alert">{saveError}</p>{/if}

    <div class="flex flex-wrap items-center gap-3">
      <Button
        onclick={save}
        loading={saving}
        disabled={!changed || saving}
        data-testid="assistant-save"
      >
        {m.common_save()}
      </Button>
      {#if changed}
        <Button variant="ghost" onclick={reset} disabled={saving}
          >{m.settings_discard_changes()}</Button
        >
      {/if}
    </div>
  {/if}
</SettingsBlock>
