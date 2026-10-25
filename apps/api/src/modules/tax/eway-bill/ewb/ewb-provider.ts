import type { EwbBill, EwbVehicleUpdate } from './ewb-payload';

/**
 * RX-25: how Luna reaches the e-way bill system. Today there is one
 * provider, manual upload: Luna writes the bulk file and the owner carries
 * it to ewaybillgst.gov.in and the result back (no GSP, user decision
 * 2026-10-25). A GSP/ASP adapter implements `generate` / `updatePartB` /
 * `cancel` and is bound to {@link EWAY_BILL_PROVIDER} instead; the
 * documents table, statuses and printing don't change.
 */
export const EWAY_BILL_PROVIDER = Symbol('EWAY_BILL_PROVIDER');

export interface EwbRegistration {
  ewbNo: string;
  ewbDate: Date;
  /** Null while only Part-A exists. */
  validUntil: Date | null;
}

export interface EwayBillProvider {
  /** `manual_upload`: files in and out; `gsp`: live calls. */
  readonly mode: 'manual_upload' | 'gsp';
  /** GSP only: generate one e-way bill now. */
  generate?(sellerGstin: string, bill: EwbBill): Promise<EwbRegistration>;
  /** GSP only: update Part-B (the vehicle). */
  updatePartB?(
    sellerGstin: string,
    update: EwbVehicleUpdate,
  ): Promise<{ validUntil: Date | null }>;
  /** GSP only: cancel an e-way bill (reason code `1`..`4`). */
  cancel?(
    sellerGstin: string,
    ewbNo: string,
    reason: string,
    remark: string,
  ): Promise<{ cancelledAt: Date }>;
}

/** The default: the owner uploads the bulk file on the e-way bill portal. */
export const MANUAL_EWB_PROVIDER: EwayBillProvider = Object.freeze({
  mode: 'manual_upload' as const,
});
