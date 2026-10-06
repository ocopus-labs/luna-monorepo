/**
 * Disable a control until `Retry-After` elapses (PRD 00 `FND-FR-42`): after a
 * 429 / `RATE_LIMITED`, resubmitting is blocked with a visible countdown.
 */
export class RetryCountdown {
  remaining = $state(0);
  #timer: ReturnType<typeof setInterval> | undefined;

  get active(): boolean {
    return this.remaining > 0;
  }

  start(seconds: number): void {
    this.stop();
    this.remaining = Math.max(0, Math.ceil(seconds));
    if (this.remaining === 0) return;
    const until = Date.now() + this.remaining * 1000;
    this.#timer = setInterval(() => {
      this.remaining = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      if (this.remaining === 0) this.stop();
    }, 250);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
  }
}
