import {
  ApiError,
  cancelGuestCall,
  createGuestCall,
  fetchGuestCalls,
  toPresentedError,
  type GuestCall,
  type GuestCalls,
  type GuestTableAuth,
} from '@ocopus/client-core';
import { SERVICE_REQUEST_COPY, type ServiceRequestType } from '@ocopus/domain/browser';
import { storeClient } from './customer.svelte';

/**
 * The guest's calls at one table (restroiq-gaps-brief §2, WC-03): what this
 * table has asked for, the call itself, and the poll that moves the strip
 * from "Waiter called" to "Someone's on the way" and away once it's done.
 * The store pages have no socket: the poll runs every 5 s while a call is
 * live and the tab is visible, and stops otherwise.
 */
export class GuestCallsState {
  data = $state<GuestCalls | null>(null);
  sheetOpen = $state(false);
  /** The type being sent. */
  sending = $state<ServiceRequestType | null>(null);
  cancelling = $state<string | null>(null);
  /** Shown in the sheet: a refusal or a note ("Already asked…"). */
  message = $state<{ tone: 'note' | 'error'; text: string } | null>(null);
  /** The business asks for the table PIN and this phone hasn't entered it. */
  pinNeeded = $state(false);
  pin = $state('');
  /** Device clock minus server clock, so the strip's timer is right. */
  skewMs = $state(0);

  readonly slug: string;
  readonly auth: GuestTableAuth;

  constructor(slug: string, auth: GuestTableAuth, initial: GuestCalls | null) {
    this.slug = slug;
    this.auth = auth;
    if (initial) this.adopt(initial);
  }

  get enabled(): boolean {
    return this.data?.enabled === true;
  }

  get live(): GuestCall[] {
    return this.data?.requests ?? [];
  }

  liveOf(type: ServiceRequestType): GuestCall | undefined {
    return this.live.find((r) => r.type === type);
  }

  private adopt(next: GuestCalls) {
    this.data = next;
    this.skewMs = Date.now() - Date.parse(next.serverTime);
  }

  async refresh(): Promise<void> {
    try {
      this.adopt(await fetchGuestCalls(storeClient(), this.slug, this.auth));
    } catch (err) {
      // Calls turned off, or the QR is no longer valid: hide the control.
      if (err instanceof ApiError && err.status === 403 && this.data) {
        this.data = { ...this.data, enabled: false, requests: [] };
      }
    }
  }

  async call(type: ServiceRequestType): Promise<void> {
    this.message = null;
    if (this.liveOf(type)) {
      this.message = { tone: 'note', text: 'Already asked. Staff have been told.' };
      return;
    }
    this.sending = type;
    try {
      const res = await createGuestCall(
        storeClient(),
        this.slug,
        this.auth,
        type,
        this.pinNeeded && /^\d{4}$/.test(this.pin) ? this.pin : undefined,
      );
      this.pinNeeded = false;
      this.pin = '';
      if (res.deduplicated) {
        this.message = { tone: 'note', text: 'Already asked. Staff have been told.' };
      } else {
        this.sheetOpen = false;
      }
      await this.refresh();
    } catch (err) {
      this.message = { tone: 'error', text: this.explain(err) };
    } finally {
      this.sending = null;
    }
  }

  async cancel(id: string): Promise<void> {
    this.cancelling = id;
    try {
      await cancelGuestCall(storeClient(), this.slug, this.auth, id);
    } catch {
      // Gone already (staff answered, or it expired): the refresh shows it.
    } finally {
      this.cancelling = null;
      await this.refresh();
    }
  }

  private explain(err: unknown): string {
    const code = err instanceof ApiError ? err.code : undefined;
    switch (code) {
      case 'TABLE_PIN_REQUIRED':
        this.pinNeeded = true;
        return 'Enter the table PIN first. A staff member can tell you.';
      case 'TABLE_PIN_INVALID':
        this.pinNeeded = true;
        this.pin = '';
        return 'That PIN isn’t right. Check it with a staff member.';
      case 'SERVICE_REQUESTS_OFF':
        if (this.data) this.data = { ...this.data, enabled: false };
        return 'Calling staff isn’t on here. Please wave to a staff member.';
      case 'TABLE_CALLS_MUTED':
      case 'QR_ORDERING_BLOCKED':
      case 'TABLE_QR_PAUSED':
      case 'SERVICE_REQUEST_LIMIT':
        return 'Please ask a staff member.';
      case 'TABLE_QR_INVALID':
        return 'This table’s QR code has changed. Ask the staff for the current one.';
      default:
        return toPresentedError(err).message;
    }
  }

  /** Poll while a call is live and the tab is visible. Returns the cleanup. */
  watch(): () => void {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (stopped || this.live.length === 0 || document.visibilityState !== 'visible') return;
      timer = setTimeout(async () => {
        await this.refresh();
        schedule();
      }, this.data?.pollMs ?? 5000);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible' && this.live.length > 0) {
        void this.refresh().then(schedule);
      } else schedule();
    };
    document.addEventListener('visibilitychange', onVisible);
    schedule();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }
}

export const GUEST_CALL_OPTIONS: readonly {
  readonly type: ServiceRequestType;
  readonly label: string;
  readonly hint: string;
}[] = [
  { type: 'waiter', label: SERVICE_REQUEST_COPY.waiter.guest, hint: 'Someone comes over to your table' },
  { type: 'bill', label: SERVICE_REQUEST_COPY.bill.guest, hint: 'We’ll bring it to the table' },
  { type: 'water', label: SERVICE_REQUEST_COPY.water.guest, hint: 'A jug or bottles for the table' },
];
