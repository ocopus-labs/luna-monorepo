import type { AgentError } from '../agent/transport';
import type { AgentMessage, AgentSession } from '../agent/model';
import type { AgentThread, ThreadStatus } from '../agent/thread';

/**
 * Rune mirror of an `AgentThread` (PRD 15 AI-FR-05). The thread is
 * framework-free and owned by the business's `AgentStore`; this copies what
 * the views read into `$state` every time it changes, so templates update.
 * Actions go to `view.thread`.
 */
export class ThreadState {
  readonly thread: AgentThread;
  messages = $state.raw<AgentMessage[]>([]);
  session = $state.raw<AgentSession | null>(null);
  status = $state<ThreadStatus>('idle');
  prevCursor = $state<string | null>(null);
  loadError = $state.raw<AgentError | null>(null);
  sendError = $state.raw<AgentError | null>(null);
  streamError = $state.raw<AgentError | null>(null);
  loadingEarlier = $state(false);
  unanswered = $state(0);
  /** toolCallId → answer given here. */
  answers = $state.raw<Record<string, boolean>>({});
  /** toolCallIds whose continuation went. */
  sent = $state.raw<readonly string[]>([]);
  answeredElsewhere = $state.raw<readonly string[]>([]);
  stopped = $state.raw<readonly string[]>([]);

  constructor(thread: AgentThread) {
    this.thread = thread;
    this.sync();
  }

  get streaming(): boolean {
    return this.status === 'streaming';
  }

  sync(): void {
    const t = this.thread;
    this.messages = t.messages;
    this.session = t.session;
    this.status = t.status;
    this.prevCursor = t.prevCursor;
    this.loadError = t.loadError;
    this.sendError = t.sendError;
    this.streamError = t.streamError;
    this.loadingEarlier = t.loadingEarlier;
    this.unanswered = t.unanswered;
    const snapshot = t.ledger.snapshot();
    this.answers = snapshot.answers;
    this.sent = snapshot.sent;
    this.answeredElsewhere = [...t.answeredElsewhere];
    this.stopped = [...t.stopped];
  }
}

/** Mirror a thread for this component's lifetime. */
export function threadView(thread: AgentThread): ThreadState {
  const view = new ThreadState(thread);
  $effect(() => thread.subscribe(() => view.sync()));
  return view;
}
