import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ServerResponse } from 'http';
import {
  streamText,
  stepCountIs,
  convertToModelMessages,
  createUIMessageStream,
  pipeUIMessageStreamToResponse,
  wrapLanguageModel,
  type LanguageModelMiddleware,
  type ToolSet,
  type UIMessage,
  type UIMessageChunk,
  type UIMessageStreamWriter,
} from 'ai';
import { PrismaService } from 'src/modules/prisma';
import {
  AiProviderService,
  ModelCatalogService,
  createModelFallback,
  stripAssistantReasoning,
  type AiProviderDefinition,
  type FallbackCandidate,
  type FallbackEvents,
  type SpecModel,
} from 'src/modules/ai';

type ModelCandidate = FallbackCandidate & { maxTools: number };
import { createPiiFirewall } from 'src/lib/ai/pii-firewall';
import { aiTenantEnabled } from 'src/lib/ai/ai-tenant-gate';
import { AgentToolsService } from './agent-tools.service';
import { AgentUsageService } from './agent-usage.service';
import {
  AgentAllowanceService,
  type AllowanceReservation,
} from './agent-allowance.service';
import { AgentSettingsService } from './agent-settings.service';
import { ASSISTANT_TURN_TOKEN_CEILING } from '@ocopus/domain';
import { endedByCeiling, turnTokens, turnTooLargeParts } from './turn-ceiling';
import { buildSystemPrompt, isDestructiveTool } from './system-prompt';
import { resolveToolApprovalSecret } from './tool-approval-secret';
import { routeTools, MAX_ROUTED_TOOLS } from './tool-groups';
import { compactHistory, userTexts } from './history-compaction';
import { titleFrom, todayIn } from './assistant-text';
import {
  buildRouterTools,
  resolveEffectiveToolName,
  resolveEffectiveToolInput,
  ROUTER_INVOKE_TOOL,
  ROUTER_SEARCH_TOOL,
} from './tool-router';
import {
  AgentSessionService,
  type AgentMessageDto,
  type ToolCallInput,
} from './agent-session.service';
import {
  applyApprovalAnswers,
  settleDanglingApprovals,
  type ApprovalAnswer,
  type ApprovalDataPart,
  type HistoryMessage,
} from './agent-history';
import { AgentConsentService } from './agent-consent.service';
import {
  isModelUnavailable,
  modelUnavailablePart,
  streamErrorText,
} from './stream-error';
import { describeConsequence, type ToolConsequence } from './consequence';
import { extractToolCalls } from './agent-tool-call';
import { planRegeneration } from './regeneration';

/** Cap on tool-call round trips per message, so a confused model can't loop. */
const MAX_STEPS = 12;

/**
 * Ceiling on one answer's length. An owner's answer is a few sentences or a
 * short table; this stops a confused model writing pages at our cost.
 */
const MAX_OUTPUT_TOKENS = 1500;

/**
 * Time limits per turn. A step is one model call plus the tools it ran; a
 * stream that goes quiet for `chunkMs` mid-answer is treated as dropped.
 */
const TURN_TIMEOUT = { totalMs: 180_000, stepMs: 90_000, chunkMs: 45_000 };

/**
 * Models tried per turn before giving up: the chosen one and two fallbacks.
 * Enough to ride out one bad model without a slow chain of refusals.
 */
const MAX_MODEL_CANDIDATES = 3;

/**
 * One retry on a transient provider error (429, 5xx, network), on top of the
 * in-turn fallback. The SDK default of two doubled a rate-limited wait.
 */
const MODEL_MAX_RETRIES = 1;

/**
 * Applied to every model this service runs. See `stripAssistantReasoning` for
 * why the model's own reasoning must not travel back to the provider; the
 * middleware is what catches it in *both* places it appears — the transcript we
 * replay, and the step-1 response the SDK re-sends as step 2's prompt.
 */
const PROMPT_COMPAT_MIDDLEWARE: LanguageModelMiddleware = {
  transformParams: ({ params }) =>
    Promise.resolve({
      ...params,
      prompt: stripAssistantReasoning(params.prompt),
    }),
};

export interface AgentChatRequest {
  userId: string;
  businessId: string;
  sessionId: string;
  /**
   * The user's question, already validated to text parts by the controller
   * (`checkUserMessage`). Absent on a plain regeneration, where the question
   * being re-asked is already in the transcript, and on an approval
   * continuation.
   */
  message?: { role: 'user'; parts: { type: 'text'; text: string }[] };
  /**
   * Answers to the trailing turn's pending approvals (contract v1.7). The only
   * thing an approval continuation carries; see `claimApprovals`.
   */
  approvals?: ApprovalAnswer[];
  /**
   * Re-run the thread from this message (B4). The named turn and everything
   * after it is superseded; what happens to the named turn itself depends on
   * its role and on whether `message` came with it — see `applyRegeneration`.
   */
  regenerateFromMessageId?: string;
  /** Optional explicit provider override from the UI's model picker. */
  providerSlug?: string;
  /**
   * The membership `BusinessAccessGuard` resolved for this request.
   *
   * Passed in rather than looked up: the guard's answer is the authoritative
   * one, it already accounts for per-member permission grants and revocations,
   * and it resolves franchise owners who have no `BusinessUser` row at all.
   */
  membership: {
    role: string;
    permissions: string[];
    /** The business's enabled features, from the guard's cached state. */
    enabledFeatures?: string[];
    /** Feature grace expiry from the same cached state. */
    featureGraceExpiresAt?: Date | string | null;
    /** RX-08: the business kind from the same cached state. */
    businessKind?: string | null;
  };
}

@Injectable()
export class AgentChatService {
  private readonly logger = new Logger(AgentChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: AiProviderService,
    private readonly catalog: ModelCatalogService,
    private readonly tools: AgentToolsService,
    private readonly usage: AgentUsageService,
    private readonly sessions: AgentSessionService,
    private readonly consent: AgentConsentService,
    private readonly allowance: AgentAllowanceService,
    private readonly settings: AgentSettingsService,
  ) {}

  /**
   * Stream a chat response to a Node ServerResponse.
   *
   * Streams rather than returns because tool-calling turns can take many
   * seconds across several steps, and an operator watching a spinner with no
   * output assumes the thing is broken.
   *
   * History comes from the database, never from the request. The client used to
   * send the whole transcript, which let it forge prior assistant turns and
   * fabricate tool results — steering the model toward a call it had never
   * legitimately reached.
   */
  async stream(req: AgentChatRequest, res: ServerResponse): Promise<void> {
    // Resolved before any work: a missing secret is a deployment fault, and
    // every tool that changes data depends on it, so there is no partial mode
    // worth entering.
    const approvalSecret = resolveToolApprovalSecret();

    // BE-AI-03: nothing leaves for a provider until this person has read which
    // providers it goes to. Checked against the providers usable *now* for
    // this business (platform-enabled minus the owner's opt-outs, D19), so a
    // provider added since they agreed asks again (D18).
    // Compliance PR-1 kill switch, before anything else is read.
    if (!aiTenantEnabled(req.businessId)) throw assistantNotAvailable();
    const usable = await this.settings.usableProviders(req.businessId);
    if (!usable.length) throw noProvider();
    await this.consent.assertConsented(
      req.businessId,
      req.userId,
      usable.map((p) => p.slug),
    );

    const context = await this.loadContext(
      req.userId,
      req.businessId,
      req.membership,
    );

    // Built from the operator's role, in-process. No API key, no HTTP hop, and
    // nothing to close afterwards.
    const surface = this.tools.build({
      businessId: req.businessId,
      userId: req.userId,
      userName: context.userName,
      role: req.membership.role,
      permissions: req.membership.permissions,
      enabledFeatures: req.membership.enabledFeatures,
      featureGraceExpiresAt: req.membership.featureGraceExpiresAt,
      businessKind: req.membership.businessKind,
      sessionId: req.sessionId,
    });

    if (surface.toolCount === 0) {
      throw new ForbiddenException({
        code: 'NO_TOOLS',
        message:
          'Your role does not grant access to any assistant tools. Ask an owner or manager to change your role.',
      });
    }

    // Resolved before `buildConversation`, which persists the user's turn.
    // Every remaining pre-stream failure — no provider, no tool-capable model —
    // now happens while the request is still side-effect free, so retrying is
    // safe. In the other order a failed turn left the question sitting in the
    // transcript unanswered, and any retry filed it a second time.
    const { model, answered, maxTools } = await this.resolveModel(
      usable,
      req.providerSlug,
    );

    // BE-AI-05: one message is reserved for a user turn (a send, a
    // regeneration, an edit-and-resend) before anything is persisted or the
    // model runs, so concurrent sends cannot overshoot and a refused turn
    // leaves no unanswered question behind. An approval continuation is part
    // of the turn that paused, and is free.
    const reservation: AllowanceReservation | undefined = req.approvals
      ? undefined
      : await this.allowance.reserve({
          businessId: req.businessId,
          userId: req.userId,
          sessionId: req.sessionId,
        });
    // Everything between the reservation and the first provider call can
    // still refuse the turn (a regeneration target gone, a transcript that
    // will not convert); the message goes back when it does.
    const releaseOnFailure = async (err: unknown): Promise<never> => {
      if (reservation) await this.allowance.release(reservation);
      throw err;
    };

    const {
      messages: uiMessages,
      approvalParts,
      claim,
      priorUsage,
    } = await this.buildConversation(req).catch(releaseOnFailure);
    // BE-AI-07 across approvals: a continuation is part of the turn that
    // paused, so the ceiling counts what that turn already spent.
    const priorTokens =
      (priorUsage?.promptTokens ?? 0) + (priorUsage?.completionTokens ?? 0);
    const last = uiMessages[uiMessages.length - 1];
    const continuedMessageId = last?.role === 'assistant' ? last.id : undefined;

    const startedAt = Date.now();
    let usage: { promptTokens: number; completionTokens: number } | undefined;
    // Set when the provider failed; with no tokens spent the turn is given
    // back (an outage must not burn the allowance).
    let providerFailed = false;

    // Per-call bookkeeping the message parts do not carry.
    //
    // `durations` is filled from the SDK's own measurement around each tool's
    // execute, which is the number worth reporting — the wall time of a step
    // also includes the model's thinking and would make every tool look slow.
    const durations = new Map<string, number>();
    const consequences = new Map<string, ToolConsequence>();

    // Cancels the run when the operator hits stop or leaves the page.
    //
    // This reverses part of B1, which drained a tee'd copy of the stream
    // specifically so a client that navigated away did not cost the operator
    // the reply. That was the wrong trade once tool calls entered the picture:
    // an abandoned run keeps up to MAX_STEPS of tool calls going, so it can
    // still *change the business's data* minutes after the operator walked
    // away, and it bills them for tokens nobody will read. Draining stays —
    // it is what guarantees `onFinish` fires, so the partial answer is
    // persisted rather than lost.
    const abort = new AbortController();
    const abortOnDisconnect = () => {
      // `close` also fires on a clean finish; only an early one is a cancel.
      if (!res.writableEnded) abort.abort();
    };
    res.on('close', abortOnDisconnect);

    const turn = this.turnTools(surface.tools, uiMessages, {
      maxTools,
      sessionId: req.sessionId,
    });
    const modelMessages = await convertToModelMessages(
      compactHistory(uiMessages).messages,
      // The tools' `toModelOutput` also shapes results replayed from history.
      { tools: turn.tools },
    ).catch((err: unknown) => {
      res.off('close', abortOnDisconnect);
      return releaseOnFailure(err);
    });

    // BE-AI-01: claim the answered approvals as late as possible — after every
    // step above that can still throw — and before the SDK can run anything.
    // Claiming earlier would let a failure in tool selection or conversion use
    // the approval up without the tool running.
    if (claim) {
      try {
        await claim();
      } catch (err) {
        res.off('close', abortOnDisconnect);
        throw err;
      }
    }

    // The generation is created *inside* `execute` so the writer is already in
    // scope when `toolApproval` fires. Building the stream around `streamText`
    // rather than piping it directly is what makes room for the consequence
    // line: the approval-request chunk the SDK emits has no free-text field
    // (`reason?: never`), so a plain-language description of a pending refund
    // has nowhere to travel except a data part written alongside it.
    const stream = createUIMessageStream({
      originalMessages: uiMessages,
      // Mid-stream failures carry a code the client can switch on (v1.7),
      // never the provider's raw error text (which can quote the prompt).
      onError: (error) => {
        this.logger.warn(
          `Chat stream error on session ${req.sessionId}: ` +
            describeError(error),
        );
        return streamErrorText(error);
      },
      execute: async ({ writer }) => {
        // When each answer was given (v1.7 `data-approval`). Already in the
        // stored turn; written here so the live client has it too.
        for (const part of approvalParts) writer.write(part);

        // BE-AI-07: set by the stop condition when the run's tokens reach
        // the ceiling, which ends the loop before the next model step.
        let ceilingHit = false;
        // Every enabled model refused before answering (MODEL_UNAVAILABLE).
        let unavailable = false;
        const result = streamText({
          model,
          instructions: buildSystemPrompt(context),
          messages: modelMessages,
          tools: turn.tools,
          activeTools: turn.activeTools,
          abortSignal: abort.signal,
          timeout: TURN_TIMEOUT,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          maxRetries: MODEL_MAX_RETRIES,
          stopWhen: [
            stepCountIs(MAX_STEPS),
            ({ steps }) =>
              (ceilingHit ||= overCeiling(priorTokens, turnTokens(steps))),
          ],
          // Destructive tools pause for explicit user approval. The secret
          // HMAC-signs each approval request so a client cannot forge one for
          // a tool the model never actually asked to run.
          toolApproval: ({ toolCall }) =>
            this.approvalFor(toolCall, {
              writer,
              consequences,
              currency: context.currency,
            }),
          experimental_toolApprovalSecret: approvalSecret,
          // Logged here instead of the SDK's console.error default; the client
          // gets the coded part from `toUIMessageStream` below.
          onError: ({ error }) => {
            providerFailed = true;
            unavailable ||= isModelUnavailable(error);
            this.logger.warn(
              `Model error on session ${req.sessionId}: ` +
                describeError(error),
            );
          },
          onToolExecutionEnd: ({ toolCall, toolExecutionMs }) => {
            durations.set(toolCall.toolCallId, toolExecutionMs);
          },
          onEnd: () => {
            res.off('close', abortOnDisconnect);
          },
        });

        // The SDK maps model errors to an error part here, not in the outer
        // stream's `onError`, so the coded text has to be supplied twice.
        //
        // Forwarded chunk by chunk rather than merged, holding back `finish`,
        // so a turn the ceiling ended can carry its `TURN_TOO_LARGE` part
        // (persisted with the message) and error (for the live client) before
        // the stream closes, in order.
        let finish: UIMessageChunk | undefined;
        let approvalPending = false;
        for await (const chunk of result.toUIMessageStream({
          onError: (e) => streamErrorText(e),
        })) {
          if (chunk.type === 'finish') {
            finish = chunk;
            continue;
          }
          if (chunk.type === 'tool-approval-request') approvalPending = true;
          writer.write(chunk);
        }
        const ended = endedByCeiling({
          ceilingHit,
          approvalPending,
          aborted: abort.signal.aborted,
        });
        if (ended) this.logCeiling(req.sessionId);
        for (const part of closingParts({ ended, unavailable })) {
          writer.write(part);
        }
        if (finish) writer.write(finish);
        usage = await usageOf(result);
      },
      // Awaited, so the response does not close until the turn and its
      // tool-call rows are stored: an approval answered the instant the stream
      // ends must find the row it claims (BE-AI-01).
      onEnd: async ({ responseMessage, isAborted }) => {
        // The provider failed before spending anything (an outage, a bad key
        // upstream): the operator got no answer, so the message goes back.
        // A stop, a partial answer or a mid-answer drop still counts.
        if (
          reservation &&
          providerFailed &&
          !isAborted &&
          (usage?.promptTokens ?? 0) + (usage?.completionTokens ?? 0) === 0 &&
          !hasVisibleOutput(responseMessage.parts)
        ) {
          await this.allowance.release(reservation);
        }
        await this.persistAssistantTurn({
          sessionId: req.sessionId,
          businessId: req.businessId,
          userId: req.userId,
          continuedMessageId,
          parts: responseMessage.parts,
          usage,
          priorUsage,
          latencyMs: Date.now() - startedAt,
          modelId: answered.modelId,
          providerSlug: answered.providerSlug,
          isAborted,
          durations,
        });
      },
    });

    this.logger.log(
      `Chat stream started: business=${req.businessId} session=${req.sessionId} provider=${answered.providerSlug} model=${answered.modelId} tools=${turn.activeTools.length}/${surface.toolCount}`,
    );

    void pipeUIMessageStreamToResponse({
      response: res,
      stream,
      // Draining a tee'd copy keeps the generation being pulled even when
      // the socket has gone, which is what guarantees `onEnd` runs and the
      // partial turn is persisted. On a disconnect the abort signal has
      // already stopped generation, so this drains a short tail rather than
      // a whole answer nobody asked for.
      consumeSseStream: ({ stream: sse }) => {
        void sse.pipeTo(new WritableStream()).catch(() => {
          // The response side owns error reporting; a failure here would
          // otherwise surface as an unhandled rejection and take the process
          // down with it.
        });
      },
    });
  }

  private logCeiling(sessionId: string): void {
    this.logger.log(
      `Turn on session ${sessionId} reached the ${ASSISTANT_TURN_TOKEN_CEILING}-token ceiling.`,
    );
  }

  /**
   * Decide whether a call pauses, and say what it will do if it runs.
   *
   * Resolves through the router first: a routed call arrives as `invoke_tool`
   * with the real target in its input, so reading the outer name alone would
   * let a refund through unapproved *and* would describe the router rather
   * than the refund on the card.
   */
  private approvalFor(
    toolCall: { toolName: string; toolCallId: string; input: unknown },
    ctx: {
      writer: UIMessageStreamWriter;
      consequences: Map<string, ToolConsequence>;
      currency: string;
    },
  ): 'user-approval' | 'not-applicable' {
    const effectiveName = resolveEffectiveToolName(
      toolCall.toolName,
      toolCall.input,
    );
    if (!isDestructiveTool(effectiveName)) return 'not-applicable';

    const consequence = describeConsequence(
      effectiveName,
      resolveEffectiveToolInput(toolCall.toolName, toolCall.input),
      { currency: ctx.currency },
    );
    ctx.consequences.set(toolCall.toolCallId, consequence);

    try {
      // Keyed by tool-call id so a turn with two pending approvals shows the
      // right sentence on each card. Persisted with the message, so reopening
      // the thread still explains what was approved.
      ctx.writer.write({
        type: 'data-consequence',
        id: toolCall.toolCallId,
        data: {
          toolCallId: toolCall.toolCallId,
          toolName: effectiveName,
          text: consequence.text,
          severity: consequence.severity,
        },
      });
    } catch (err) {
      // A card without a consequence line still works — it falls back to the
      // tool name. Failing the approval outright would be a far worse trade.
      this.logger.warn(
        `Could not write consequence for ${effectiveName}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }

    return 'user-approval';
  }

  /**
   * Server-owned history plus whatever the client is allowed to add.
   *
   * A user turn is persisted before the model runs, so a crash mid-stream
   * loses the answer but never the question.
   */
  private async buildConversation(req: AgentChatRequest): Promise<{
    messages: UIMessage[];
    approvalParts: ApprovalDataPart[];
    /** Set on an approval continuation; run just before streaming. */
    claim?: () => Promise<void>;
    /** On a continuation: the tokens the paused turn already spent. */
    priorUsage?: { promptTokens: number; completionTokens: number };
  }> {
    const history = req.regenerateFromMessageId
      ? await this.applyRegeneration(req, req.regenerateFromMessageId)
      : await this.sessions.loadHistory(req.sessionId);

    const messages: HistoryMessage[] = history.map((m) => ({
      id: m.id,
      role: m.role,
      parts: m.parts,
    }));
    // An earlier approved call whose outcome was never stored (persistence
    // failed, or the client dropped mid-tool) must not reach the model as a
    // dangling call: providers reject a tool call with no result, and the
    // model would tell the operator it never happened.
    settleDanglingApprovals(messages, req.approvals ? messages.length - 1 : -1);

    const done = (
      approvalParts: ApprovalDataPart[] = [],
      claim?: () => Promise<void>,
    ) => ({
      messages: messages as unknown as UIMessage[],
      approvalParts,
      claim,
    });

    if (req.approvals) {
      const resumed = this.resumeApprovals(req, messages);
      const paused = history[history.length - 1]?.usage;
      return {
        ...done(resumed.dataParts, resumed.claim),
        ...(paused
          ? {
              priorUsage: {
                promptTokens: paused.promptTokens ?? 0,
                completionTokens: paused.completionTokens ?? 0,
              },
            }
          : {}),
      };
    }

    // A plain regeneration contributes no new turn: the question is already the
    // last thing in the truncated transcript, validated by `applyRegeneration`.
    if (!req.message) return done();

    const stored = await this.sessions.appendMessage(req.sessionId, {
      role: 'user',
      parts: req.message.parts,
    });
    messages.push({ id: stored.id, role: 'user', parts: req.message.parts });
    return done();
  }

  /**
   * Turn `{ toolCallId, approved }` answers into the resumed turn, exactly once
   * (BE-AI-01, BE-AI-02).
   *
   * The answered parts are built from the server's stored copy
   * (`applyApprovalAnswers`); the client contributes the boolean and nothing
   * else, so it cannot fabricate a tool result (AI-07). Then each call is
   * claimed in a transaction before the model runs (`claimApprovals`), so a
   * double click, a retry or a second tab gets a 409 instead of running the
   * approved tool twice (AI-06).
   */
  private resumeApprovals(
    req: AgentChatRequest,
    messages: HistoryMessage[],
  ): { dataParts: ApprovalDataPart[]; claim: () => Promise<void> } {
    const trailing = messages[messages.length - 1];
    // 409, not 503. The server is fine; the client is replaying a turn that
    // no longer has anything pending — usually a stale tab.
    if (!trailing || trailing.role !== 'assistant') throw nothingToResume();

    const answeredAt = new Date();
    const plan = applyApprovalAnswers(
      trailing,
      req.approvals ?? [],
      answeredAt,
    );
    if (plan.outcome === 'nothing-pending' || plan.outcome === 'unknown-call') {
      throw nothingToResume();
    }
    if (plan.outcome === 'incomplete') {
      throw new BadRequestException({
        code: 'APPROVAL_INCOMPLETE',
        message:
          'Answer every action waiting in this turn, once each, in the same request.',
      });
    }

    trailing.parts = plan.parts;
    return {
      dataParts: plan.dataParts,
      claim: () =>
        this.sessions.claimApprovals({
          businessId: req.businessId,
          sessionId: req.sessionId,
          messageId: trailing.id,
          userId: req.userId,
          answers: plan.answers,
          parts: plan.parts,
          answeredAt,
        }),
    };
  }

  /**
   * Retire the turns a regeneration replaces, and return what is left.
   *
   * Everything is validated *before* anything is superseded. Retiring first and
   * discovering afterwards that there is no question left to ask would leave the
   * operator with a thread shorter than the one they had and no answer to show
   * for it — and superseding is not something a failed request should do half of.
   *
   * What the named turn itself means depends on why it was named:
   *
   *  - **assistant, alone** — "answer that again". The turn goes, and the run
   *    restarts from the question before it.
   *  - **user, alone** — "ask that again". The turn stays; only what followed it
   *    goes, because it *is* the question.
   *  - **anything, with a `message`** — edit-and-resend. The turn goes and the
   *    replacement takes its place.
   */
  private async applyRegeneration(
    req: AgentChatRequest,
    messageId: string,
  ): Promise<AgentMessageDto[]> {
    const ctx = { businessId: req.businessId, userId: req.userId };
    const target = await this.sessions.requireMessage(ctx, messageId);
    if (target.sessionId !== req.sessionId) {
      // The message exists and this operator owns it, but it belongs to another
      // one of their threads. Reported as missing *from this conversation*,
      // which is what the client asked about.
      throw new NotFoundException({
        code: 'MESSAGE_NOT_FOUND',
        message: 'That message is not part of this conversation.',
      });
    }

    const history = await this.sessions.loadHistory(req.sessionId);
    const plan = planRegeneration(history, messageId, Boolean(req.message));

    if (plan.outcome === 'refused') {
      if (plan.code === 'MESSAGE_NOT_FOUND') {
        throw new NotFoundException({
          code: 'MESSAGE_NOT_FOUND',
          message: 'That message is no longer part of this conversation.',
        });
      }
      // 409, not 400. The request is well-formed; the thread just has nothing
      // before that answer to ask again.
      throw new ConflictException({
        code: 'NOTHING_TO_REGENERATE',
        message: 'There is no question before that answer to ask again.',
      });
    }

    const kept = history.slice(0, plan.kept);
    const superseded = await this.sessions.supersedeFrom(
      req.sessionId,
      plan.inclusive ? target.seq : target.seq + 1,
    );
    this.logger.log(
      `Regenerating session ${req.sessionId} from message ${messageId}: ` +
        `${superseded} turn(s) superseded, ${kept.length} kept.`,
    );

    return kept;
  }

  /**
   * Write the assistant's turn.
   *
   * An approval continuation supersedes the paused message it resumes rather
   * than following it — the resumed run re-emits the whole turn, so appending
   * would leave a truncated duplicate in the transcript.
   */
  private async persistAssistantTurn(args: {
    sessionId: string;
    businessId: string;
    userId: string;
    continuedMessageId?: string;
    parts: unknown[];
    usage?: { promptTokens: number; completionTokens: number };
    /** What the paused turn had already spent (approval continuation). */
    priorUsage?: { promptTokens: number; completionTokens: number };
    latencyMs: number;
    modelId: string;
    providerSlug: string;
    isAborted: boolean;
    durations: Map<string, number>;
  }): Promise<void> {
    // Tokens recorded even for an aborted turn: they were spent whether or
    // not anyone read the answer. The message itself was counted when it was
    // reserved, so cancelling a turn does not sidestep the allowance.
    await this.usage.recordTokens({
      businessId: args.businessId,
      userId: args.userId,
      promptTokens: args.usage?.promptTokens ?? 0,
      completionTokens: args.usage?.completionTokens ?? 0,
    });

    try {
      // A continued turn stores the whole turn's tokens, so the next
      // continuation's ceiling (and the Details tooltip) see all of it.
      const usage = {
        promptTokens:
          args.usage === undefined
            ? undefined
            : args.usage.promptTokens + (args.priorUsage?.promptTokens ?? 0),
        completionTokens:
          args.usage === undefined
            ? undefined
            : args.usage.completionTokens +
              (args.priorUsage?.completionTokens ?? 0),
        latencyMs: args.latencyMs,
        modelId: args.modelId,
      };

      const stored = args.continuedMessageId
        ? await this.sessions.replaceMessage(args.continuedMessageId, {
            parts: args.parts,
            ...usage,
          })
        : await this.sessions.appendMessage(args.sessionId, {
            role: 'assistant',
            parts: args.parts,
            providerSlug: args.providerSlug,
            ...usage,
          });

      // The tool-call audit trail. Written after the message because the rows
      // hang off it; a failure here is logged and swallowed inside the service,
      // since the operator has already read the answer and the destructive
      // calls are separately guaranteed by `AuditLog`.
      const calls: ToolCallInput[] = extractToolCalls(args.parts).map(
        (call) => {
          const durationMs = args.durations.get(call.toolCallId);
          return {
            ...call,
            ...(durationMs === undefined
              ? {}
              : { durationMs: Math.round(durationMs) }),
            // Whoever sent the turn that carried the answer is the approver —
            // an approval is only ever answered by the operator resuming their
            // own paused conversation.
            ...(call.approved !== undefined ? { approvedBy: args.userId } : {}),
          };
        },
      );
      await this.sessions.recordToolCalls(
        {
          messageId: stored.id,
          sessionId: args.sessionId,
          businessId: args.businessId,
        },
        calls,
      );

      // An aborted turn is still worth keeping — a half-written answer is
      // useful context — but it is a poor thing to name the thread after.
      if (!args.isAborted) {
        await this.maybeAutoTitle(args.sessionId, args.businessId, args.userId);
      }
    } catch (err) {
      // The response has already been streamed to the operator; throwing here
      // would only produce an unhandled rejection.
      this.logger.error(
        `Failed to persist assistant turn for session ${args.sessionId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /**
   * Name the thread from its first question.
   *
   * Runs after the response has been streamed, and never throws — an
   * untitled session renders as "New conversation", which is a far smaller
   * problem than a failed request.
   */
  private async maybeAutoTitle(
    sessionId: string,
    businessId: string,
    userId: string,
  ): Promise<void> {
    const session = await this.prisma.agentSession.findFirst({
      where: { id: sessionId, businessId, userId },
      select: { title: true, messageCount: true },
    });
    // Only the first exchange. Later turns wander off-topic, and re-titling a
    // thread the operator has learned to recognise is worse than a stale title.
    if (!session || session.title || session.messageCount > 2) return;

    const history = await this.sessions.loadHistory(sessionId);
    const firstUserText = history
      .find((m) => m.role === 'user')
      ?.parts.filter(isTextPart)
      .map((p) => p.text)
      .join(' ')
      .trim();

    if (!firstUserText) return;

    // Built from the question itself rather than by a second model call:
    // one fewer provider request per conversation (free tiers cap requests
    // per day) and nothing else leaves for a provider.
    try {
      await this.sessions.applyAutoTitle(sessionId, titleFrom(firstUserText));
    } catch (err) {
      this.logger.warn(
        `Auto-title skipped for session ${sessionId}: ${describeError(err)}`,
      );
    }
  }

  /**
   * The tools this turn is sent (`routeTools`): the whole surface stays in
   * `tools` so any of them can run through `invoke_tool` and replayed
   * results are shaped by their own `toModelOutput`; `activeTools` is what
   * the provider actually sees, capped at `MAX_ROUTED_TOOLS`.
   */
  private turnTools(
    surfaceTools: ToolSet,
    messages: readonly UIMessage[],
    turn: { maxTools: number; sessionId: string },
  ): { tools: ToolSet; activeTools: string[] } {
    const routed = routeTools(
      Object.keys(surfaceTools),
      userTexts(messages),
      Math.min(MAX_ROUTED_TOOLS, turn.maxTools) - 2,
    );
    const tools: ToolSet = {
      ...surfaceTools,
      ...buildRouterTools({
        allTools: surfaceTools,
        directNames: new Set(routed.names),
      }),
    };
    this.logger.log(
      `Tool routing on session ${turn.sessionId}: ${routed.names.length} of ${Object.keys(surfaceTools).length} sent ` +
        `(${routed.groups.join(',')}, from ${routed.source}); the rest via ${ROUTER_SEARCH_TOOL}.`,
    );
    return {
      tools,
      activeTools: [...routed.names, ROUTER_SEARCH_TOOL, ROUTER_INVOKE_TOOL],
    };
  }

  /**
   * The model for this turn: the first enabled tool-capable model of the
   * first usable provider (the UI's pick first), with the next ones in line
   * behind it as in-turn fallbacks (`createModelFallback`). A model that fails
   * before answering — OpenRouter's data-policy 404, a dead key, a rate
   * limit — hands the same, already-masked request to the next one and sits
   * out a cooldown, so the operator gets an answer instead of an error.
   *
   * Providers with no enabled tool-capable model are skipped rather than
   * failing the request — a provider can be enabled before its catalog has
   * been curated.
   */
  private async resolveModel(
    usable: readonly AiProviderDefinition[],
    preferred?: string,
  ) {
    if (!usable.length) throw noProvider();

    const candidates = await this.collectCandidates(
      preferFirst(usable, preferred),
    );
    const primary = candidates[0];
    if (!primary) {
      throw new ServiceUnavailableException({
        code: 'NO_PROVIDER',
        message:
          'No enabled AI model supports tool calling. Enable a tool-capable model in Admin → AI Providers.',
      });
    }

    // Which model actually answered, for the stored turn and the usage row.
    const answered = {
      providerSlug: primary.providerSlug,
      modelId: primary.modelId,
    };
    const fallback = createModelFallback(
      candidates,
      this.fallbackEvents(candidates, answered),
    );

    return {
      model: wrapLanguageModel({
        model: primary.model,
        // The PII firewall first (compliance PR-1): contact details become
        // placeholders before the prompt leaves for the provider, and come
        // back resolved in the model's text and tool-call inputs. A fresh
        // vault per request (this runs once per turn / title). The fallback
        // sits innermost, so every candidate gets the masked prompt.
        middleware: [
          createPiiFirewall().middleware,
          PROMPT_COMPAT_MIDDLEWARE,
          fallback,
        ],
      }),
      answered,
      // Tool cap of the tightest candidate, so a fallback can take the same
      // request unchanged.
      maxTools: Math.min(...candidates.map((c) => c.maxTools)),
    };
  }

  /** Up to `MAX_MODEL_CANDIDATES` models across the providers, in order. */
  private async collectCandidates(
    providers: readonly AiProviderDefinition[],
  ): Promise<ModelCandidate[]> {
    const candidates: ModelCandidate[] = [];
    for (const def of providers) {
      const client = this.providers.getClient(def.slug);
      if (!client) continue;
      for (const modelId of await this.catalog.resolveCandidates(def.slug)) {
        candidates.push({
          providerSlug: def.slug,
          modelId,
          model: client(modelId) as SpecModel,
          maxTools: def.maxTools,
        });
      }
    }
    return candidates.slice(0, MAX_MODEL_CANDIDATES);
  }

  /** Cooldowns, the metadata-only log line, and which model answered. */
  private fallbackEvents(
    candidates: readonly ModelCandidate[],
    answered: { providerSlug: string; modelId: string },
  ): FallbackEvents {
    return {
      onFailure: (c, reason) => {
        this.catalog.reportFailure(c, reason);
        const next = candidates[candidates.findIndex((x) => x === c) + 1];
        this.logger.warn(
          `Model ${c.providerSlug}/${c.modelId} refused the request (${reason}); ` +
            (next
              ? `trying ${next.providerSlug}/${next.modelId}.`
              : 'no other enabled model.'),
        );
      },
      onSuccess: (c) => {
        this.catalog.reportSuccess(c);
        answered.providerSlug = c.providerSlug;
        answered.modelId = c.modelId;
      },
    };
  }

  /**
   * Facts for the system prompt.
   *
   * The role is **not** looked up here. It comes from the membership the guard
   * resolved, because a franchise owner reaching one of their own locations has
   * no `BusinessUser` row and the old query fell back to `'staff'` — telling
   * the model, in the prompt, that an owner was a staff member.
   */
  private async loadContext(
    userId: string,
    businessId: string,
    membership: { role: string },
  ) {
    const [restaurant, user] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { name: true, type: true, currency: true, timezone: true },
      }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      }),
    ]);

    const timezone = restaurant?.timezone ?? 'UTC';
    return {
      businessName: restaurant?.name ?? 'this business',
      businessType: restaurant?.type ?? 'business',
      currency: restaurant?.currency ?? 'INR',
      timezone,
      userName: user?.name || user?.email || 'the operator',
      userRole: membership.role,
      today: todayIn(timezone),
    };
  }
}

/**
 * Parts that close a turn which ended early, persisted with the message so a
 * reopened thread still says why: the token ceiling (data part + live error)
 * or every model refusing (data part; the live error already went out).
 */
function closingParts(state: {
  ended: boolean;
  unavailable: boolean;
}): UIMessageChunk[] {
  if (state.ended) {
    const { dataPart, errorText } = turnTooLargeParts();
    return [dataPart, { type: 'error', errorText }];
  }
  return state.unavailable ? [modelUnavailablePart()] : [];
}

/** Whole-turn token usage once the stream has drained; zeros when unknown. */
async function usageOf(result: {
  totalUsage: PromiseLike<{ inputTokens?: number; outputTokens?: number }>;
}): Promise<{ promptTokens: number; completionTokens: number }> {
  try {
    const total = await result.totalUsage;
    return {
      promptTokens: total?.inputTokens ?? 0,
      completionTokens: total?.outputTokens ?? 0,
    };
  } catch {
    // A failed turn has no usage to report.
    return { promptTokens: 0, completionTokens: 0 };
  }
}

/**
 * A loggable line for a provider/stream error that carries no content.
 *
 * Never the message or the response body: a provider's error can quote the
 * prompt back, and the prompt carries decrypted customer rows from tool
 * output. Name, HTTP status and retryability are enough to triage.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return 'non-Error value';
  const e = error as Error & {
    statusCode?: unknown;
    isRetryable?: unknown;
    reason?: unknown;
  };
  const bits = [e.name];
  if (typeof e.reason === 'string') bits.push(`reason=${e.reason}`);
  if (typeof e.statusCode === 'number') bits.push(`status=${e.statusCode}`);
  if (typeof e.isRetryable === 'boolean')
    bits.push(`retryable=${e.isRetryable}`);
  return bits.join(' ');
}

/** BE-AI-07: the turn's tokens (with a paused turn's) reached the ceiling. */
function overCeiling(priorTokens: number, stepTokens: number): boolean {
  return priorTokens + stepTokens >= ASSISTANT_TURN_TOKEN_CEILING;
}

/** The UI's pick first, then the rest in fallback order. */
function preferFirst(
  usable: readonly AiProviderDefinition[],
  preferred?: string,
): readonly AiProviderDefinition[] {
  if (!preferred) return usable;
  return [
    ...usable.filter((p) => p.slug === preferred),
    ...usable.filter((p) => p.slug !== preferred),
  ];
}

function noProvider(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'NO_PROVIDER',
    message:
      'No AI provider is enabled and configured. A platform administrator must enable one in Admin → AI Providers.',
  });
}

function assistantNotAvailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'ASSISTANT_NOT_AVAILABLE',
    message:
      'The assistant is not available for this business yet: it stays off until the AI services it uses are named in the privacy notice.',
  });
}

function nothingToResume(): ConflictException {
  return new ConflictException({
    code: 'NOTHING_TO_RESUME',
    message: 'There is no pending action to approve in this conversation.',
  });
}

/** Whether a turn showed the operator anything: text or a tool step. */
export function hasVisibleOutput(parts: readonly unknown[]): boolean {
  return parts.some((part) => {
    if (isTextPart(part)) return part.text.trim().length > 0;
    const type = (part as { type?: unknown } | null)?.type;
    return (
      typeof type === 'string' &&
      (type.startsWith('tool-') || type === 'dynamic-tool')
    );
  });
}

function isTextPart(part: unknown): part is { type: 'text'; text: string } {
  return (
    typeof part === 'object' &&
    part !== null &&
    (part as { type?: unknown }).type === 'text' &&
    typeof (part as { text?: unknown }).text === 'string'
  );
}
