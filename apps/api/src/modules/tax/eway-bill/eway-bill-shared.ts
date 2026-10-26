import { Prisma } from '@prisma/client';
import {
  ewayBillTransportProblems,
  isEwayBillNumber,
  EWAY_BILL_TRANSPORT_MODES,
  EWAY_BILL_VEHICLE_TYPES,
  type EwayBillTransport,
} from '@ocopus/domain';
import { openText, sealText } from 'src/lib/crypto/contact-seal';
import { irpEwbDetails } from './ewb/ewb-payload';

/**
 * RX-25: what the e-way bill and e-invoice services share: reading and
 * sealing the stored transport details, the IRP channel's `EwbDtls`, and
 * recording an e-way bill number the IRP returned with an IRN. No Nest
 * here; every query names the outlet (`businessId`).
 */

/** Transport details as stored: encrypted JSON (vehicle, transporter). */
export function sealTransport(t: EwayBillTransport | null): string | null {
  if (!t) return null;
  return sealText(JSON.stringify(cleanTransport(t)), { untrusted: true });
}

/** The stored transport details, or null (unreadable counts as none). */
export function openTransport(
  value: string | null | undefined,
): EwayBillTransport | null {
  const text = openText(value ?? null);
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    return cleanTransport(raw as unknown as EwayBillTransport);
  } catch {
    return null;
  }
}

const s = (v: unknown, max: number): string | null => {
  const t = typeof v === 'string' ? v.trim().slice(0, max) : '';
  return t || null;
};

/** Only the known fields, trimmed; an unknown mode reads as road. */
export function cleanTransport(t: EwayBillTransport): EwayBillTransport {
  const mode = String(t.mode ?? '1');
  const vt = String(t.vehicleType ?? '');
  return {
    mode: (mode in EWAY_BILL_TRANSPORT_MODES
      ? mode
      : '1') as EwayBillTransport['mode'],
    vehicleNo:
      s(t.vehicleNo, 20)
        ?.toUpperCase()
        .replace(/[\s-]+/g, '') ?? null,
    vehicleType: (EWAY_BILL_VEHICLE_TYPES as readonly string[]).includes(vt)
      ? (vt as EwayBillTransport['vehicleType'])
      : null,
    transporterId: s(t.transporterId, 15)?.toUpperCase() ?? null,
    transporterName: s(t.transporterName, 100),
    transDocNo: s(t.transDocNo, 16),
    transDocDate:
      typeof t.transDocDate === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(t.transDocDate)
        ? t.transDocDate
        : null,
  };
}

/** A stored number that is the portal's (the old simulated ones are not). */
export function realEwayBillNumber(
  no: string | null | undefined,
): string | null {
  return no && isEwayBillNumber(no) ? no.replace(/\s+/g, '') : null;
}

type Reader = Pick<Prisma.TransactionClient, 'ewayBillDocument'>;

/**
 * IRP channel: the `EwbDtls` for each of these invoices whose transport
 * details are saved, valid, and still waiting for a number. Keyed by order
 * id. The caller authorised `outletId`.
 */
export async function irpEwbDetailsFor(
  prisma: Reader,
  outletId: string,
  orderIds: readonly string[],
  /** RX-11: `transfer` for transfer invoices (ids are transfer ids). */
  sourceKind: 'order' | 'transfer' = 'order',
): Promise<Map<string, Record<string, string | number>>> {
  const out = new Map<string, Record<string, string | number>>();
  if (orderIds.length === 0) return out;
  const docs = await prisma.ewayBillDocument.findMany({
    where: {
      businessId: outletId,
      sourceKind,
      sourceId: { in: [...orderIds] },
      channel: 'irp',
      status: { in: ['draft', 'exported', 'failed'] },
      ewbNo: null,
    },
    select: { sourceId: true, distanceKm: true, transport: true },
  });
  for (const d of docs) {
    const t = openTransport(d.transport);
    if (d.distanceKm == null || !t) continue;
    if (ewayBillTransportProblems(d.distanceKm, t).length) continue;
    out.set(d.sourceId, irpEwbDetails(d.distanceKm, t));
  }
  return out;
}

/** After the e-invoice export: those IRP-channel rows went in the file. */
export async function markIrpEwbExported(
  tx: Reader,
  outletId: string,
  orderIds: readonly string[],
  at: Date,
  sourceKind: 'order' | 'transfer' = 'order',
): Promise<void> {
  if (orderIds.length === 0) return;
  await tx.ewayBillDocument.updateMany({
    where: {
      businessId: outletId,
      sourceKind,
      sourceId: { in: [...orderIds] },
      channel: 'irp',
      status: { in: ['draft', 'exported', 'failed'] },
      ewbNo: null,
    },
    data: { status: 'exported', exportedAt: at, exportCount: { increment: 1 } },
  });
}

export interface IrpEwayBill {
  outletId: string;
  orderId: string;
  sellerGstin: string;
  docNumber: string;
  /** `YYYY-MM-DD`. */
  docDate: string;
  value: Prisma.Decimal | null;
  ewbNo: string;
  ewbDate: Date | null;
  validUntil: Date | null;
  userId: string;
  /** Every outlet on the GSTIN the caller may act for: one number, one document. */
  gstinOutletIds: readonly string[];
  /** RX-11: a transfer invoice (`orderId` is then the transfer id). */
  sourceKind?: 'order' | 'transfer';
}

/**
 * The IRP returned an e-way bill number with an IRN (the invoice's
 * `EwbDtls` were in the e-invoice file): record it on the invoice's e-way
 * bill row (made if missing) and on the order, inside the caller's
 * transaction. False when the number can't be taken (another document of
 * the outlet has it, or this one has another number).
 */
export async function recordIrpEwayBill(
  tx: Prisma.TransactionClient,
  e: IrpEwayBill,
): Promise<boolean> {
  if (!isEwayBillNumber(e.ewbNo)) return false;
  const sourceKind = e.sourceKind ?? 'order';
  const existing = await tx.ewayBillDocument.findUnique({
    where: {
      businessId_sourceKind_sourceId: {
        businessId: e.outletId,
        sourceKind,
        sourceId: e.orderId,
      },
    },
    select: { id: true, ewbNo: true },
  });
  if (existing?.ewbNo && existing.ewbNo !== e.ewbNo) return false;
  if (existing?.ewbNo === e.ewbNo) return true;
  const taken = await tx.ewayBillDocument.findFirst({
    where: {
      businessId: { in: [e.outletId, ...e.gstinOutletIds] },
      ewbNo: e.ewbNo,
    },
    select: { id: true },
  });
  if (taken) return false;
  if (sourceKind === 'order') {
    const n = await tx.$executeRaw(Prisma.sql`
      UPDATE orders SET eway_bill_number = ${e.ewbNo}
      WHERE id = ${e.orderId} AND business_id = ${e.outletId}
        AND (eway_bill_number IS NULL OR eway_bill_number = ${e.ewbNo}
             OR eway_bill_number LIKE 'SIMULATED-%')`);
    if (n === 0) return false;
  }
  const fields = {
    status: 'generated',
    origin: 'irp_import',
    channel: 'irp',
    ewbNo: e.ewbNo,
    ewbDate: e.ewbDate,
    validUntil: e.validUntil,
    importedAt: new Date(),
    lastError: null,
    payload: null,
  };
  if (existing) {
    await tx.ewayBillDocument.updateMany({
      where: { id: existing.id, businessId: e.outletId },
      data: fields,
    });
  } else {
    await tx.ewayBillDocument.create({
      data: {
        businessId: e.outletId,
        sourceKind,
        sourceId: e.orderId,
        orderId: sourceKind === 'order' ? e.orderId : null,
        sellerGstin: e.sellerGstin,
        docType: 'INV',
        docNumber: e.docNumber,
        docDate: new Date(`${e.docDate}T00:00:00Z`),
        payloadTotal: e.value,
        createdBy: e.userId,
        ...fields,
      },
    });
  }
  await tx.auditLog.create({
    data: {
      businessId: e.outletId,
      userId: e.userId,
      action: 'tax.eway_bill_recorded',
      resource: sourceKind === 'order' ? 'order' : 'stock_transfer',
      resourceId: e.orderId,
      details: (sourceKind === 'order'
        ? { orderId: e.orderId, origin: 'irp_import' }
        : { transferId: e.orderId, origin: 'irp_import' }) as object,
    },
  });
  return true;
}
