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
  import {
    Alert,
    Button,
    Checkbox,
    ErrorState,
    Field,
    FormFooter,
    FormSkeleton,
    Icon,
    Input,
    SettingRow,
    SettingsGroup,
    Switch,
    toast,
  } from '@ocopus/ui';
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

<SettingsGroup
  id="assistant"
  title={m.settings_feature_ai_assistant()}
  description={m.settings_assistant_desc()}
>
  {#if query.isError && !query.data}
    <ErrorState
      title={m.settings_section_error_title({ what: m.settings_assistant_noun() })}
      message={m.settings_section_error_body({ message: toPresentedError(query.error).message })}
      onRetry={() => query.refetch()}
      retrying={query.isFetching}
    />
  {:else if !settings || !form}
    <div data-testid="assistant-settings-loading">
      <span class="sr-only">{m.settings_assistant_loading()}</span>
      <FormSkeleton rows={4} toggles />
    </div>
  {:else}
    <div class="flex flex-col divide-y" data-testid="assistant-settings">
      <!-- Monthly allowance (read-only, from the plan) -->
      <SettingRow
        label={m.settings_assistant_allowance()}
        description={allowanceSummary(settings.allowance, ws.timezone)}
      >
        {#snippet control()}
          <Button variant="ghost" href={`${ws.tenant}/settings/assistant-usage`}>
            {m.settings_rail_assistant_usage()}
            <Icon name="arrow-right" size={16} />
          </Button>
        {/snippet}
      </SettingRow>

      <!-- Daily limit per person -->
      <SettingRow
        label={m.settings_assistant_daily_limit()}
        description={m.settings_assistant_daily_limit_hint()}
        error={attempted ? errors.dailyLimit : null}
      >
        {#snippet control()}
          <Input
            bind:value={form!.dailyLimit}
            inputmode="numeric"
            placeholder={m.settings_assistant_no_limit()}
            class="w-32 text-right tabular-nums"
            data-testid="assistant-daily-limit"
          />
        {/snippet}
      </SettingRow>

      <!-- Who can use it -->
      <fieldset class="flex flex-col gap-2 py-4">
        <legend class="text-sm font-medium text-foreground">{m.settings_assistant_who()}</legend>
        <p class="text-[0.8125rem] leading-5 text-muted-foreground">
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
          <p class="text-[0.8125rem] leading-5 text-pretty text-muted-foreground">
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
            <p id="assistant-provider-last" class="text-xs text-muted-foreground">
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
          <p class="text-[0.8125rem] leading-5 text-pretty text-muted-foreground">{paragraph}</p>
        {/each}
        {#if enabledLabels.join() !== savedLabels.join()}
          <p class="text-[0.8125rem] text-muted-foreground">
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
          <Button variant="outline" onclick={reload}>{m.common_reload()}</Button>
        {/snippet}
      </Alert>
    {/if}

    <FormFooter
      changes={changed && !conflict ? 1 : 0}
      {saving}
      error={saveError}
      onSave={() => void save()}
      onDiscard={reset}
      saveTestId="assistant-save"
    />
  {/if}
</SettingsGroup>
