import { readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai';
import type { PolicyClient } from '../http/clients';
import { agentChatUrl, fetchAgentSession, type AgentHttp } from './api';
import type { AgentMessage, AgentPart, AgentSession } from './model';
import { pendingApprovals, ranWriteTool } from './parts';
import { registerSessionDisposer } from '../realtime/session-disposers';
import {
  AgentError,
  agentErrorOf,
  approvalsBody,
  parseStreamErrorText,
  postChat,
  regenerateBody,
  userMessageBody,
  type ChatBody,
} from './transport';

/**
 * One conversation's live state (PRD 15 AI-FR-05, AI-FR-11..23), with no
 * framework in it: the Svelte binding (`@ocopus/client-core/svelte`) only
 * subscribes. A thread is created once per session by the business's
 * `AgentStore` and outlives routes, so a stream keeps going while the user
 * moves between screens.
 *
 * The server owns history: every POST is one of the four v1.7 bodies, and
 * after each turn the thread re-reads the session to adopt the server's ids.
 * Nothing here is ever written to storage.
 */

/**
 * Answers keyed by `toolCallId`, shared by every thread of the business
 * (AI-FR-21): a double click, or the same approval rendered twice, records
 * one answer and sends one continuation.
 */
export class ApprovalLedger {
  private readonly answers = new Map<string, boolean>();
  private readonly sent = new Set<string>();

  /** Record an answer; false when this call was already answered here. */
  answer(toolCallId: string, approved: boolean): boolean {
    if (this.answers.has(toolCallId)) return false;
    this.answers.set(toolCallId, approved);
    return true;
  }

  get(toolCallId: string): boolean | undefined {
    return this.answers.get(toolCallId);
  }

  /** Claim these answers for one continuation; false if any already went. */
  claimSend(toolCallIds: readonly string[]): boolean {
    if (toolCallIds.some((id) => this.sent.has(id))) return false;
    for (const id of toolCallIds) this.sent.add(id);
    return true;
  }

  /** A copy for views. */
  snapshot(): { answers: Record<string, boolean>; sent: string[] } {
    return { answers: Object.fromEntries(this.answers), sent: [...this.sent] };
  }

  isSent(toolCallId: string): boolean {
    return this.sent.has(toolCallId);
  }

  /** Forget answers the server still shows as pending (the user may answer again). */
  release(toolCallIds: readonly string[]): void {
    for (const id of toolCallIds) {
      this.answers.delete(id);
      this.sent.delete(id);
    }
  }

  clear(): void {
    this.answers.clear();
    this.sent.clear();
  }
}

export type ThreadStatus = 'idle' | 'loading' | 'ready' | 'streaming';

export interface ThreadDeps {
  client: PolicyClient;
  http: AgentHttp;
  businessId: string;
  sessionId: string;
  ledger: ApprovalLedger;
  /** After every turn: re-read status; refresh other screens if data changed. */
  onTurnEnd?: (info: { wroteData: boolean }) => void;
  onUnauthorized?: () => void;
  /** Injected in tests. */
  readStream?: typeof readUIMessageStream;
}

export interface SendResult {
  ok: boolean;
  error?: AgentError;
}

let localIds = 0;

export class AgentThread {
  readonly sessionId: string;
  session: AgentSession | null = null;
  messages: AgentMessage[] = [];
  prevCursor: string | null = null;
  status: ThreadStatus = 'idle';
  /** Load failure (hydrate or load earlier). */
  loadError: AgentError | null = null;
  /** A send refused before the stream opened. */
  sendError: AgentError | null = null;
  /** The last turn was cut short mid-stream (`PROVIDER_ERROR`, a drop). */
  streamError: AgentError | null = null;
  loadingEarlier = false;
  /** Assistant turns the user stopped. */
  readonly stopped = new Set<string>();
  /** A question the server refused before streaming, for the composer to take back. */
  private rejected: string | null = null;
  /** Approvals the server says were answered elsewhere (`NOTHING_TO_RESUME`). */
  readonly answeredElsewhere = new Set<string>();

  private readonly deps: ThreadDeps;
  private readonly listeners = new Set<() => void>();
  private abort: AbortController | null = null;
  private stoppedByUser = false;
  private disposed = false;

  constructor(deps: ThreadDeps) {
    this.deps = deps;
    this.sessionId = deps.sessionId;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    if (this.disposed) return;
    for (const l of this.listeners) l();
  }

  /** The text of a refused send, once (AI-FR-09: the draft is never lost). */
  takeRejectedText(): string | null {
    const text = this.rejected;
    this.rejected = null;
    return text;
  }

  get streaming(): boolean {
    return this.status === 'streaming';
  }

  get ledger(): ApprovalLedger {
    return this.deps.ledger;
  }

  /** The trailing assistant turn's calls still waiting for an answer. */
  get pending(): ReturnType<typeof pendingApprovals> {
    const last = this.messages[this.messages.length - 1];
    return last && last.role === 'assistant' ? pendingApprovals(last) : [];
  }

  /** Pending calls the user has not answered yet (composer gate, §5.4). */
  get unanswered(): number {
    return this.pending.filter(
      (c) => this.deps.ledger.get(c.toolCallId) === undefined && !this.answeredElsewhere.has(c.toolCallId),
    ).length;
  }

  // ── reading ──────────────────────────────────────────────────────────

  async hydrate(options: { quiet?: boolean } = {}): Promise<void> {
    if (!options.quiet) {
      this.status = this.status === 'streaming' ? 'streaming' : 'loading';
      this.loadError = null;
      this.notify();
    }
    try {
      const page = await fetchAgentSession(this.deps.client, this.deps.businessId, this.sessionId);
      if (this.disposed) return;
      this.session = page.session;
      this.messages = page.messages;
      this.prevCursor = page.prevCursor;
      this.loadError = null;
      // An approval the server still shows as pending after a failed send
      // can be answered again, by the user, explicitly (never auto-retried).
      const pendingIds = this.pending.map((c) => c.toolCallId);
      const stale = pendingIds.filter((id) => this.deps.ledger.isSent(id));
      if (stale.length) this.deps.ledger.release(stale);
    } catch (error) {
      this.loadError = agentErrorOf(error);
    } finally {
      if (this.status !== 'streaming') this.status = 'ready';
      this.notify();
    }
  }

  /** Older messages (AI-FR-12): never while a turn is in flight; de-duplicated. */
  async loadEarlier(): Promise<void> {
    if (this.streaming || this.loadingEarlier || !this.prevCursor) return;
    this.loadingEarlier = true;
    this.notify();
    try {
      const page = await fetchAgentSession(
        this.deps.client,
        this.deps.businessId,
        this.sessionId,
        this.prevCursor,
      );
      const known = new Set(this.messages.map((m) => m.id));
      this.messages = [...page.messages.filter((m) => !known.has(m.id)), ...this.messages];
      this.prevCursor = page.prevCursor;
    } catch (error) {
      const e = agentErrorOf(error);
      if (e.code === 'INVALID_CURSOR') await this.hydrate();
      else this.loadError = e;
    } finally {
      this.loadingEarlier = false;
      this.notify();
    }
  }

  // ── sending ──────────────────────────────────────────────────────────

  /** A new question. On a refusal the caller keeps the draft (AI-FR-09). */
  send(text: string): Promise<SendResult> {
    const trimmed = text.trim();
    if (!trimmed || this.streaming) return Promise.resolve({ ok: false });
    const snapshot = this.messages;
    this.messages = [...this.messages, localUserMessage(trimmed)];
    return this.run(userMessageBody(trimmed), { rollback: snapshot, text: trimmed });
  }

  /** Re-run from a message (B4). Restores the thread if refused. */
  regenerate(messageId: string): Promise<SendResult> {
    if (this.streaming) return Promise.resolve({ ok: false });
    const index = this.messages.findIndex((m) => m.id === messageId);
    if (index < 0) return Promise.resolve({ ok: false });
    const snapshot = this.messages;
    const keep = this.messages[index]?.role === 'assistant' ? index : index + 1;
    this.messages = this.messages.slice(0, keep);
    return this.run(regenerateBody(messageId), { rollback: snapshot });
  }

  /** Edit-and-resend a user turn (AI-FR-16). */
  editAndResend(messageId: string, text: string): Promise<SendResult> {
    const trimmed = text.trim();
    if (this.streaming || !trimmed) return Promise.resolve({ ok: false });
    const index = this.messages.findIndex((m) => m.id === messageId && m.role === 'user');
    if (index < 0) return Promise.resolve({ ok: false });
    const snapshot = this.messages;
    this.messages = [...this.messages.slice(0, index), localUserMessage(trimmed)];
    return this.run(regenerateBody(messageId, trimmed), { rollback: snapshot, text: trimmed });
  }

  /**
   * Answer one approval (AI-FR-21). The answer is recorded once per
   * `toolCallId`; the continuation goes once every pending call of the turn
   * is answered, with only `{ toolCallId, approved }` per call (BE-AI-02),
   * and is never retried automatically.
   */
  async answer(toolCallId: string, approved: boolean): Promise<SendResult> {
    if (this.streaming) return { ok: false };
    const pending = this.pending;
    if (!pending.some((c) => c.toolCallId === toolCallId)) return { ok: false };
    if (!this.deps.ledger.answer(toolCallId, approved)) return { ok: false };
    this.notify();

    const answers = pending.map((c) => ({
      toolCallId: c.toolCallId,
      approved: this.deps.ledger.get(c.toolCallId),
    }));
    if (answers.some((a) => a.approved === undefined)) return { ok: true };
    const ids = answers.map((a) => a.toolCallId);
    if (!this.deps.ledger.claimSend(ids)) return { ok: false };

    const body = approvalsBody(answers as { toolCallId: string; approved: boolean }[]);
    this.markResponded(answers as { toolCallId: string; approved: boolean }[]);
    return this.run(body, { continuation: true, approvalIds: ids });
  }

  stop(): void {
    if (!this.abort) return;
    this.stoppedByUser = true;
    this.abort.abort();
  }

  dispose(): void {
    this.abort?.abort();
    this.disposed = true;
    this.listeners.clear();
  }

  private markResponded(answers: { toolCallId: string; approved: boolean }[]): void {
    const byId = new Map(answers.map((a) => [a.toolCallId, a.approved]));
    const last = this.messages[this.messages.length - 1];
    if (!last) return;
    const parts = last.parts.map((p): AgentPart => {
      const id = typeof p.toolCallId === 'string' ? p.toolCallId : null;
      if (!id || !byId.has(id) || p.state !== 'approval-requested') return p;
      const approval = (typeof p.approval === 'object' && p.approval) || {};
      return { ...p, state: 'approval-responded', approval: { ...approval, approved: byId.get(id) } };
    });
    this.messages = [...this.messages.slice(0, -1), { ...last, parts }];
  }

  private async run(
    body: ChatBody,
    options: {
      rollback?: AgentMessage[];
      continuation?: boolean;
      approvalIds?: string[];
      text?: string;
    },
  ): Promise<SendResult> {
    const controller = new AbortController();
    this.abort = controller;
    this.stoppedByUser = false;
    this.status = 'streaming';
    this.sendError = null;
    this.streamError = null;
    this.notify();

    let chunks: ReadableStream<UIMessageChunk>;
    try {
      chunks = await postChat({
        url: agentChatUrl(this.deps.http, this.deps.businessId, this.sessionId),
        body,
        signal: controller.signal,
        fetch: this.deps.http.fetch,
        onUnauthorized: this.deps.onUnauthorized,
      });
    } catch (error) {
      const e = agentErrorOf(error);
      this.abort = null;
      this.status = 'ready';
      if (options.continuation) {
        // The claim may or may not have happened server-side: re-read rather
        // than resend (AI-FR-22). A lost claim is "already answered".
        if (e.code === 'NOTHING_TO_RESUME') {
          for (const id of options.approvalIds ?? []) this.answeredElsewhere.add(id);
        } else {
          this.sendError = e;
        }
        await this.hydrate({ quiet: true });
        return { ok: false, error: e };
      }
      if (options.rollback) this.messages = options.rollback;
      if (options.text) this.rejected = options.text;
      this.sendError = e;
      this.notify();
      return { ok: false, error: e };
    }

    let streamError: AgentError | null = null;
    let sawFinish = false;
    const tapped = chunks.pipeThrough(
      new TransformStream<UIMessageChunk, UIMessageChunk>({
        transform(chunk, out) {
          if (chunk.type === 'finish') sawFinish = true;
          if (chunk.type === 'error') {
            const parsed = parseStreamErrorText(chunk.errorText);
            streamError = new AgentError({ ...parsed, status: 200, midStream: true });
          }
          out.enqueue(chunk);
        },
      }),
    );

    const base = options.continuation ? this.messages[this.messages.length - 1] : undefined;
    const read = this.deps.readStream ?? readUIMessageStream;
    let dropped = false;
    let assistantId: string | null = base?.id ?? null;
    try {
      for await (const snapshot of read({
        message: base as unknown as UIMessage | undefined,
        stream: tapped,
        terminateOnError: false,
        onError: () => undefined,
      })) {
        if (this.disposed) break;
        assistantId = snapshot.id;
        this.upsertAssistant(snapshot, base?.id);
        this.notify();
      }
    } catch {
      dropped = true;
    }
    // A stream that ends without `finish` and without an error part was cut.
    if (!sawFinish && !streamError) dropped = true;
    if (this.stoppedByUser) dropped = false;

    const wasStopped = this.stoppedByUser || controller.signal.aborted;
    this.abort = null;
    this.status = 'ready';
    if (streamError) this.streamError = streamError;
    else if (dropped) this.streamError = new AgentError({ code: 'INTERRUPTED', status: 0, midStream: true });
    const finished = this.messages[this.messages.length - 1];
    const wroteData = !!finished && finished.role === 'assistant' && ranWriteTool(finished);
    this.notify();

    // Adopt the server's ids and the persisted turn (decrypted the same way
    // a reload would show it). A dropped approval continuation lands here
    // too: whatever the server recorded is rendered, nothing is resent.
    await this.hydrate({ quiet: true });
    if (wasStopped && !this.disposed) {
      const last = this.messages[this.messages.length - 1];
      if (last?.role === 'assistant') this.stopped.add(last.id);
      else if (assistantId) this.stopped.add(assistantId);
      this.notify();
    }
    this.deps.onTurnEnd?.({ wroteData });
    return streamError || dropped ? { ok: false, error: this.streamError ?? undefined } : { ok: true };
  }

  private upsertAssistant(snapshot: UIMessage, baseId: string | undefined): void {
    const message: AgentMessage = {
      id: snapshot.id,
      role: 'assistant',
      parts: snapshot.parts as unknown as AgentPart[],
      createdAt: new Date().toISOString(),
    };
    const targetId = baseId ?? snapshot.id;
    const index = this.messages.findIndex((m) => m.id === targetId || m.id === snapshot.id);
    if (index >= 0) {
      const prev = this.messages[index];
      const next = [...this.messages];
      next[index] = { ...prev, ...message, createdAt: prev?.createdAt ?? message.createdAt };
      this.messages = next;
    } else {
      this.messages = [...this.messages, message];
    }
  }
}

function localUserMessage(text: string): AgentMessage {
  localIds += 1;
  return {
    id: `local-${localIds}`,
    role: 'user',
    parts: [{ type: 'text', text }],
    createdAt: new Date().toISOString(),
  };
}

/**
 * Every thread of one business (AI-FR-05). Switching business or signing out
 * disposes the store: streams abort and nothing of business A survives into
 * business B.
 */
export class AgentStore {
  readonly businessId: string;
  readonly ledger = new ApprovalLedger();
  /** Drafts per session (`'new'` for the home composer), in memory only. */
  readonly drafts = new Map<string, string>();
  private readonly threads = new Map<string, AgentThread>();
  private readonly deps: Omit<ThreadDeps, 'sessionId' | 'ledger'>;

  constructor(deps: Omit<ThreadDeps, 'sessionId' | 'ledger'>) {
    this.deps = deps;
    this.businessId = deps.businessId;
  }

  thread(sessionId: string): AgentThread {
    let thread = this.threads.get(sessionId);
    if (!thread) {
      thread = new AgentThread({ ...this.deps, sessionId, ledger: this.ledger });
      this.threads.set(sessionId, thread);
    }
    return thread;
  }

  forget(sessionId: string): void {
    this.threads.get(sessionId)?.dispose();
    this.threads.delete(sessionId);
    this.drafts.delete(sessionId);
  }

  get size(): number {
    return this.threads.size;
  }

  dispose(): void {
    for (const t of this.threads.values()) t.dispose();
    this.threads.clear();
    this.drafts.clear();
    this.ledger.clear();
  }
}

let current: AgentStore | null = null;

/** The store for this business; a different business disposes the old one. */
export function agentStoreFor(deps: Omit<ThreadDeps, 'sessionId' | 'ledger'>): AgentStore {
  if (current && current.businessId === deps.businessId) return current;
  current?.dispose();
  current = new AgentStore(deps);
  registerSessionDisposer('agent-stores', () => disposeAgentStores());
  return current;
}

/** Sign-out, support-session exit, business switch (AI-FR-29). */
export function disposeAgentStores(businessId?: string): void {
  if (!current) return;
  if (businessId && current.businessId !== businessId) return;
  current.dispose();
  current = null;
}
