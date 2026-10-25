import type { Prisma } from '@prisma/client';
import { isAccountingDocType, type AccountingDocType } from '@ocopus/domain';

/**
 * RX-01 (retail-erp-plan §6): the one way a document reaches the books.
 *
 * Call it with the document's own transaction client, after the document is
 * written and before the transaction commits, so the outbox row exists if
 * and only if the document does. Lane E's projector (RX-28) turns each row
 * into a balanced journal entry. An edit that changes the money enqueues the
 * next `version`; the projector reverses the previous version's entry.
 *
 * Idempotent per (business, doc type, doc id, version): a retried
 * transaction or a second call for the same version writes nothing more.
 * A bad reference is a caller bug (500), not client input. No network or
 * queue call happens here (CLAUDE.md: never put a non-DB await
 * inside a `$transaction` callback).
 */
export interface AccountingDocRef {
  businessId: string;
  docType: AccountingDocType;
  docId: string;
  /** 1 for a new document; +1 for each edit that changes the money. */
  version?: number;
}

export async function enqueueAccounting(
  tx: Pick<Prisma.TransactionClient, 'accountingOutbox'>,
  doc: AccountingDocRef,
): Promise<void> {
  const version = doc.version ?? 1;
  if (!isAccountingDocType(doc.docType)) {
    throw new Error(`Unknown accounting document type: ${String(doc.docType)}`);
  }
  if (!Number.isInteger(version) || version < 1) {
    throw new Error(
      `Accounting document version must be a whole number from 1: ${version}`,
    );
  }
  if (!doc.businessId || !doc.docId) {
    throw new Error(
      'An accounting document needs a business and a document id',
    );
  }
  await tx.accountingOutbox.createMany({
    data: [
      {
        businessId: doc.businessId,
        docType: doc.docType,
        docId: doc.docId,
        version,
      },
    ],
    skipDuplicates: true,
  });
}
