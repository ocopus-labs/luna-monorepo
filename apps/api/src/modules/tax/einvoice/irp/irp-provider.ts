import type { IrpDocument } from './irp-payload';

/**
 * RX-24: how Luna reaches the IRP. Today there is one provider, manual
 * upload: Luna writes the bulk file and the owner carries it to the portal
 * and the response back (no GSP, user decision 2026-10-25). A GSP/ASP
 * adapter implements `register`/`cancel` and is bound to
 * {@link EINVOICE_IRP_PROVIDER} instead; the documents table, statuses and
 * printing don't change.
 */
export const EINVOICE_IRP_PROVIDER = Symbol('EINVOICE_IRP_PROVIDER');

export interface IrpRegistration {
  irn: string;
  ackNo: string;
  ackDate: Date;
  signedInvoice: string | null;
  signedQrCode: string;
}

export interface EinvoiceIrpProvider {
  /** `manual_upload`: files in and out; `gsp`: live calls. */
  readonly mode: 'manual_upload' | 'gsp';
  /** GSP only: register one document now. */
  register?(
    sellerGstin: string,
    document: IrpDocument,
  ): Promise<IrpRegistration>;
  /** GSP only: cancel an IRN (reason code `1`..`4`). */
  cancel?(
    sellerGstin: string,
    irn: string,
    reason: string,
    remark: string,
  ): Promise<{ cancelledAt: Date }>;
}

/** The default: the owner uploads the bulk file on the IRP portal. */
export const MANUAL_UPLOAD_PROVIDER: EinvoiceIrpProvider = Object.freeze({
  mode: 'manual_upload' as const,
});
