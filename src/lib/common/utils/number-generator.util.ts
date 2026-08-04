import { randomUUID } from 'crypto';

function timestampBase36(): string {
  return Date.now().toString(36).toUpperCase();
}

function randomSuffix(length: number = 6): string {
  return randomUUID().replace(/-/g, '').substring(0, length).toUpperCase();
}

export function generateOrderNumber(): string {
  return `ORD-${timestampBase36()}-${randomSuffix(4)}`;
}

export function generatePaymentNumber(): string {
  return `PAY-${timestampBase36()}-${randomSuffix(8)}`;
}

export function generateReceiptNumber(): string {
  return `RCP-${timestampBase36()}-${randomSuffix(8)}`;
}

export function generatePurchaseOrderNumber(): string {
  return `PO-${timestampBase36()}-${randomSuffix(4)}`;
}

export function generateAppointmentNumber(): string {
  return `APT-${timestampBase36()}-${randomSuffix(4)}`;
}
