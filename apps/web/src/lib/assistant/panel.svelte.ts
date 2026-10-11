/**
 * The assistant panel's state (assistant brief §5.6, PRD 15 AI-FR-05/06,
 * AI-FR-42): open or closed, which conversation it shows, and a question
 * handed off from the dashboard or reports.
 *
 * Memory only: never the URL, never storage (§8.5). One per tab, reset when
 * the business changes. The hand-off is taken once, so a question is sent at
 * most one time however many components look at it.
 */
class AssistantPanelState {
  open = $state(false);
  /** The conversation shown, or null for a new one. */
  sessionId = $state<string | null>(null);
  #handoff = $state<string | null>(null);
  /** Where focus goes back to on close (the launcher that opened it). */
  #returnFocus: HTMLElement | null = null;

  /** A question is waiting to be sent. */
  get pendingHandoff(): boolean {
    return this.#handoff !== null;
  }

  show(from?: HTMLElement | null): void {
    if (from) this.#returnFocus = from;
    else if (!this.open && typeof document !== 'undefined') {
      const active = document.activeElement;
      this.#returnFocus = active instanceof HTMLElement ? active : null;
    }
    this.open = true;
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    const target = this.#returnFocus;
    this.#returnFocus = null;
    if (target?.isConnected) queueMicrotask(() => target.focus());
  }

  toggle(from?: HTMLElement | null): void {
    if (this.open) this.close();
    else this.show(from);
  }

  /** Start a new conversation in the panel. */
  newChat(): void {
    this.sessionId = null;
  }

  /** Show a conversation (after a send started it, or from the full page). */
  showSession(sessionId: string): void {
    this.sessionId = sessionId;
  }

  /**
   * Hand a question to the assistant (AI-FR-42): opens a new conversation in
   * the panel, which sends it once. Empty text just opens the panel.
   */
  handoff(text: string, from?: HTMLElement | null): void {
    const question = text.trim();
    this.sessionId = null;
    this.#handoff = question ? question : null;
    this.show(from);
  }

  /** The handed-off question, once; null after the first take. */
  takeHandoff(): string | null {
    const text = this.#handoff;
    this.#handoff = null;
    return text;
  }

  /** A business switch or sign-out: nothing carries over. */
  reset(): void {
    this.open = false;
    this.sessionId = null;
    this.#handoff = null;
    this.#returnFocus = null;
  }
}

export const assistantPanel = new AssistantPanelState();

/**
 * Pages the launcher and panel never appear on (D17): busy touch surfaces
 * where a stray tap costs money, the public display, and the assistant's own
 * full page (which already is the assistant).
 */
const NO_PANEL = [
  /\/pos(\/|$)/,
  /\/kitchen-display(\/|$)/,
  /\/tables\/hall(\/|$)/,
  /\/display(\/|$)/,
  /\/assistant(\/|$)/,
];

export function panelAllowedOn(pathname: string): boolean {
  return !NO_PANEL.some((re) => re.test(pathname));
}
