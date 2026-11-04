<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    approvalAnswers,
    consequences,
    formatTime,
    messageText,
    parseStreamErrorText,
    toolCalls,
    toolLabel,
    toolProgressLabel,
    toolResource,
    type AgentMessage,
    type ToolCallView,
  } from '@ocopus/client-core';
  import type { ThreadState } from '@ocopus/client-core/svelte';
  import {
    ApprovalCard,
    Button,
    CopyButton,
    EnvelopeView,
    IconButton,
    MessageText,
    Textarea,
    ToolSteps,
    Tooltip,
    toEnvelope,
    type ApprovalDetail,
    type ApprovalState,
    type ToolStep,
  } from '@ocopus/ui';
  import { formatMoney } from '@ocopus/client-core';

  /**
   * One turn (assistant brief §5.2–5.4). The user's turn is a quiet muted
   * bubble on the right; the assistant's is plain text on the surface, in
   * this order: tool activity, the answer, result envelopes, approval cards,
   * then the actions row (hidden while streaming, AI-FR-16).
   */
  interface Props {
    message: AgentMessage;
    view: ThreadState;
    /** The trailing turn (only it can stream or be answered). */
    last: boolean;
    timezone: string;
    currency: string;
    interrupted?: boolean;
    onRegenerate?: () => void;
    onEdit?: (text: string) => void;
    onBranch?: () => void;
    onRate?: (rating: 'up' | 'down') => void;
    focusApproval?: boolean;
    /** A stopped turn says it counted when the allowance is short (§5.2). */
    stoppedCounts?: boolean;
  }

  let {
    message,
    view,
    last,
    timezone,
    currency,
    interrupted = false,
    stoppedCounts = false,
    onRegenerate,
    onEdit,
    onBranch,
    onRate,
    focusApproval = false,
  }: Props = $props();

  const streaming = $derived(last && view.streaming);
  const text = $derived(messageText(message));
  const calls = $derived(toolCalls(message));
  const conseq = $derived(consequences(message));
  const answers = $derived(approvalAnswers(message));
  const time = (iso: string | null) => (iso ? formatTime(iso, { timeZone: timezone }) : null);
  const UNREADABLE = 'This result could not be decrypted.';
  /** A tool's error text; JSON `{code, message}` (v1.7 error formatting) is read, never shown raw. */
  function errorOf(call: ToolCallView): string | undefined {
    if (!call.errorText) return undefined;
    const parsed = parseStreamErrorText(call.errorText);
    return parsed.code === 'UNKNOWN' ? call.errorText : parsed.message || parsed.code;
  }

  function unreadable(call: ToolCallView): boolean {
    const out = call.output as { error?: unknown } | undefined;
    return (
      call.errorText === UNREADABLE ||
      (!!out && typeof out === 'object' && out.error === UNREADABLE)
    );
  }

  function stepOf(call: ToolCallView): ToolStep {
    const base = { id: call.toolCallId, resource: toolResource(call.toolName) };
    switch (call.state) {
      case 'output-available':
        return {
          ...base,
          label: toolLabel(call.toolName),
          state: 'done',
          ...(unreadable(call) ? { detail: "This result can't be shown" } : {}),
        };
      case 'output-error':
        return {
          ...base,
          label: toolLabel(call.toolName),
          state: 'failed',
          detail: unreadable(call) ? "This result can't be shown" : errorOf(call),
        };
      case 'output-denied':
        return { ...base, label: toolLabel(call.toolName), state: 'declined' };
      case 'approval-requested':
        return { ...base, label: toolLabel(call.toolName), state: 'waiting' };
      default:
        return streaming
          ? { ...base, label: toolProgressLabel(call.toolName), state: 'running' }
          : { ...base, label: toolLabel(call.toolName), state: 'failed', detail: "Didn't finish" };
    }
  }

  const steps = $derived(calls.map(stepOf));
  let stepsOpen = $state(false);

  /** Calls that paused for a human (the server's signed approval). */
  const gated = $derived(calls.filter((c) => c.approvalId !== null || conseq.has(c.toolCallId)));

  function approvalState(call: ToolCallView): ApprovalState {
    if (view.answeredElsewhere.includes(call.toolCallId)) return 'answered-elsewhere';
    switch (call.state) {
      case 'approval-requested': {
        if (!last) return 'not-answerable';
        const answer = view.answers[call.toolCallId];
        if (answer === undefined) return 'awaiting';
        return view.sent.includes(call.toolCallId) ? 'sending' : 'queued';
      }
      case 'approval-responded':
        if (call.approved === false) return 'declined';
        // Approved with no result stored: never a spinner once the turn is over.
        return streaming ? 'running' : 'unrecorded';
      case 'output-available':
        return 'done';
      case 'output-error':
        return 'failed';
      case 'output-denied':
        return 'declined';
      default:
        return 'running';
    }
  }

  function details(call: ToolCallView): ApprovalDetail[] {
    const input = call.input;
    if (!input || typeof input !== 'object') return [];
    return Object.entries(input as Record<string, unknown>)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .slice(0, 12)
      .map(([k, v]) => ({
        label: k
          .replace(/([a-z])([A-Z])/g, '$1 $2')
          .replace(/[_-]+/g, ' ')
          .replace(/^./, (c) => c.toUpperCase()),
        value: typeof v === 'object' ? JSON.stringify(v) : String(v),
      }));
  }

  function hasContent(output: unknown): boolean {
    const e = toEnvelope(output);
    if (!e) return false;
    if (e.kind === 'table') return e.rows.length > 0;
    if (e.kind === 'record') return e.fields.length > 0;
    if (e.kind === 'series') return e.points.length > 0;
    return true;
  }
  // Results worth showing under the answer; the rest stay in the steps.
  const envelopes = $derived(
    calls
      .filter((c) => c.state === 'output-available' && !unreadable(c) && hasContent(c.output))
      .slice(-3),
  );
  const shownBelow = $derived(new Set(envelopes.map((c) => c.toolCallId)));
  const resources = $derived([...new Set(steps.map((s) => s.resource).filter(Boolean))].join(', '));
  const stopped = $derived(view.stopped.includes(message.id));
  // BE-AI-07: a turn the per-turn ceiling ended carries a persisted part, so
  // a reopened thread still says why it stopped.
  const turnError = (code: string) =>
    message.parts.some(
      (p) =>
        p.type === 'data-turn-error' &&
        (p.data as { code?: unknown } | undefined)?.code === code,
    );
  const turnTooLarge = $derived(turnError('TURN_TOO_LARGE'));
  // Every enabled model refused before answering: said on the turn itself,
  // so a reopened thread explains the empty answer.
  const modelUnavailable = $derived(turnError('MODEL_UNAVAILABLE'));

  // ── edit (user turn) ──
  let editing = $state(false);
  let draft = $state('');
  function startEdit() {
    draft = text;
    editing = true;
  }

  const details$ = $derived(
    message.usage
      ? m.ai_u4_x_took({ seconds: (message.usage.latencyMs / 1000).toFixed(1) })
      : null,
  );
  const money = (amount: number, code: string) => formatMoney(amount, code);
</script>

{#if message.role === 'user'}
  <div class="group flex flex-col items-end gap-1" data-role="user">
    {#if editing}
      <div class="flex w-full max-w-[80%] flex-col gap-2">
        <Textarea bind:value={draft} rows={3} aria-label={m.ai_u4_x_edit_your_question()} />
        <div class="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onclick={() => (editing = false)}>{m.common_cancel()}</Button>
          <Button
            size="sm"
            disabled={!draft.trim()}
            onclick={() => {
              editing = false;
              onEdit?.(draft);
            }}>{m.common_send()}</Button
          >
        </div>
      </div>
    {:else}
      <div class="flex w-full items-center justify-end gap-1">
        {#if !view.streaming}
          <!-- Time and Edit sit beside the bubble, shown on hover or focus. -->
          <div
            class="flex items-center gap-1 opacity-100 transition-opacity focus-within:opacity-100 md:opacity-0 md:group-hover:opacity-100"
          >
            {#if time(message.createdAt)}<span
                class="px-1 text-xs text-muted-foreground tabular-nums"
                >{time(message.createdAt)}</span
              >{/if}
            {#if onEdit && !message.id.startsWith('local-')}
              <IconButton
                label={m.ai_u4_x_edit_question()}
                icon="edit"
                size="sm"
                class="text-muted-foreground"
                onclick={startEdit}
              />
            {/if}
          </div>
        {/if}
        <div
          class="max-w-[80%] rounded-xl bg-muted px-4 py-2.5 text-[1rem] leading-6 whitespace-pre-wrap text-foreground md:text-[0.9375rem]"
        >
          {text}
        </div>
      </div>
    {/if}
  </div>
{:else}
  <div class="flex flex-col gap-3" data-role="assistant">
    {#if steps.length > 0}
      <ToolSteps {steps} bind:open={stepsOpen}>
        {#snippet result(step)}
          {@const call = calls.find((c) => c.toolCallId === step.id)}
          {#if call && !unreadable(call) && !shownBelow.has(call.toolCallId)}
            <EnvelopeView
              output={call.output}
              {currency}
              timeZone={timezone}
              formatMoney={money}
              maxRows={10}
            />
          {/if}
        {/snippet}
      </ToolSteps>
    {/if}

    {#if text || streaming}
      <MessageText
        {text}
        streaming={streaming && !calls.some((c) => c.state === 'input-available')}
      />
    {/if}

    {#each envelopes as call (call.toolCallId)}
      <EnvelopeView output={call.output} {currency} timeZone={timezone} formatMoney={money} />
    {/each}

    {#each gated as call (call.toolCallId)}
      {@const c = conseq.get(call.toolCallId)}
      {@const answered = answers.get(call.toolCallId)}
      <ApprovalCard
        consequence={c?.text ?? ''}
        toolLabel={toolLabel(call.toolName).toLowerCase()}
        severity={c?.severity ?? 'medium'}
        details={details(call)}
        state={approvalState(call)}
        approved={view.answers[call.toolCallId] ?? true}
        answeredAt={answered ? time(answered.answeredAt) : null}
        error={unreadable(call) ? m.ai_u4_x_cant_show() : (errorOf(call) ?? null)}
        autofocus={focusApproval}
        onApprove={() => void view.thread.answer(call.toolCallId, true)}
        onDecline={() => void view.thread.answer(call.toolCallId, false)}
      />
    {/each}

    {#if modelUnavailable}
      <div class="flex flex-col gap-1 text-sm" role="status" data-testid="model-unavailable">
        <p class="font-medium text-foreground">{m.ai_u4_model_title()}</p>
        <p class="text-muted-foreground">{m.ai_u4_model_body()}</p>
      </div>
    {/if}
    {#if turnTooLarge}
      <p class="text-sm text-muted-foreground" data-testid="turn-too-large">
        {m.ai_u4_x_too_large()}
      </p>
    {/if}
    {#if stopped}
      <p class="text-sm text-muted-foreground">
        {stoppedCounts ? m.ai_u4_x_stopped_counted() : m.ai_u4_x_stopped()}
      </p>
    {/if}
    {#if interrupted}
      <p
        class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
        data-testid="interrupted"
      >
        {m.ai_u4_x_interrupted_partial()}
      </p>
    {/if}

    {#if !streaming && !message.id.startsWith('local-')}
      <div class="-ml-2 flex flex-wrap items-center gap-1" data-testid="message-actions">
        {#if text}<CopyButton value={text} variant="ghost" aria-label={m.ai_u4_x_copy_answer()} />{/if}
        {#if onRegenerate}<IconButton
            label={m.ai_u4_x_regenerate()}
            icon="refresh"
            size="sm"
            onclick={() => onRegenerate?.()}
          />{/if}
        {#if onBranch}<IconButton
            label={m.ai_u4_x_branch()}
            icon="branch"
            size="sm"
            onclick={() => onBranch?.()}
          />{/if}
        <IconButton
          label={m.ai_u4_x_good()}
          icon="thumb-up"
          size="sm"
          aria-pressed={message.feedback === 'up'}
          class={message.feedback === 'up' ? 'text-foreground' : 'text-muted-foreground'}
          onclick={() => message.feedback !== 'up' && onRate?.('up')}
        />
        <IconButton
          label={m.ai_u4_x_bad()}
          icon="thumb-down"
          size="sm"
          aria-pressed={message.feedback === 'down'}
          class={message.feedback === 'down' ? 'text-foreground' : 'text-muted-foreground'}
          onclick={() => message.feedback !== 'down' && onRate?.('down')}
        />
        {#if resources}
          <Button
            variant="link"
            size="sm"
            class="text-muted-foreground"
            onclick={() => (stepsOpen = !stepsOpen)}>{m.ai_u4_x_used({ resources })}</Button
          >
        {/if}
        {#if details$}
          <Tooltip content={details$}>
            {#snippet trigger(props)}
              <Button {...props} variant="ghost" size="sm" class="text-muted-foreground"
                >{m.ai_u4_x_details()}</Button
              >
            {/snippet}
          </Tooltip>
        {/if}
      </div>
    {/if}
  </div>
{/if}
