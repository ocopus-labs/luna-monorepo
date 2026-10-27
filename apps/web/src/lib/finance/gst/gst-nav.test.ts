import { describe, expect, it } from 'vitest';
import type { GstAccess } from '$lib/finance/access';
import { gstNavTabs } from './gst-nav';

const all: GstAccess = {
  read: true,
  reason: null,
  registered: true,
  exportCsv: true,
  settings: false,
  gstr1: true,
  gstr3b: true,
  gstr2b: true,
  gstr2bImport: true,
  einvoice: { read: true, export: true, import: true, cancel: true },
  ewayBill: { read: true, export: true, import: true, transport: true, cancel: true },
} as GstAccess;

describe('gstNavTabs (QA ACC-6)', () => {
  it('links every GST page, carrying the month to the monthly ones', () => {
    const tabs = gstNavTabs('/retail/andheri', all, 'gstr1', '2026-10');
    expect(tabs.map((t) => t.href)).toEqual([
      '/retail/andheri/gst?month=2026-10',
      '/retail/andheri/gst/gstr1?month=2026-10',
      '/retail/andheri/gst/gstr3b?month=2026-10',
      '/retail/andheri/gst/gstr2b?month=2026-10',
      '/retail/andheri/gst/einvoice',
      '/retail/andheri/gst/eway-bill',
    ]);
    expect(tabs.filter((t) => t.current).map((t) => t.id)).toEqual(['gstr1']);
  });

  it('shows only the pages the caller may open, and drops a bad month', () => {
    const tabs = gstNavTabs(
      '/r/x',
      { ...all, gstr2b: false, einvoice: { ...all.einvoice, read: false } },
      'summary',
      'oct',
    );
    expect(tabs.map((t) => t.id)).toEqual(['summary', 'gstr1', 'gstr3b', 'eway']);
    expect(tabs[0]?.href).toBe('/r/x/gst');
  });
});
