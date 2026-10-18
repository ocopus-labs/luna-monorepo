import { describe, expect, it } from 'vitest';
import {
  CATALOG_CHANGE_SCOPES,
  ORDER_PII_FIELDS,
  ORDER_TABLE_FIELDS,
  TABLE_QR_ROLES,
  canReadTableQr,
  catalogScopesForSections,
  menuForRole,
  menuItemForRole,
  parseCatalogChanged,
  parseMemberChanged,
  memberRoom,
  toPersistedFloorAreas,
  toPersistedOrder,
  toPersistedOrders,
  toPersistedTable,
  toSocketOrder,
  toStaffTable,
  withoutMenuCost,
  withoutMenuItemCost,
} from '../src/read-layer';
import {
  IMAGE_PRESETS,
  IMAGE_PRESET_SPECS,
  allImagePresetTransformations,
  imagePresetTransformation,
} from '../src/media';

const order = {
  id: 'o1',
  orderNumber: 'A-1',
  total: 420,
  customerInfo: { name: 'Asha', phone: '+919800000000' },
  deliveryAddress: { line1: '12 MG Road', pincode: '560001' },
  trackingToken: 'tok_secret',
  customerPhone: '+919800000000',
  customerEmail: 'a@example.com',
  customer: { id: 'c1', name: 'Asha', phone: '+919800000000', email: 'a@example.com' },
  items: [{ id: 'i1', name: 'Dosa' }],
};

describe('order projections', () => {
  it('the socket projection drops contact data and keeps customer id + name', () => {
    const s = toSocketOrder(order) as Record<string, unknown>;
    for (const f of ORDER_PII_FIELDS) expect(s).not.toHaveProperty(f);
    expect(s.customer).toEqual({ id: 'c1', name: 'Asha' });
    expect(s.items).toEqual(order.items);
  });

  it('the persisted projection also drops the customer name', () => {
    const p = toPersistedOrder(order) as Record<string, unknown>;
    for (const f of ORDER_PII_FIELDS) expect(p).not.toHaveProperty(f);
    expect(p.customer).toEqual({ id: 'c1' });
    const json = JSON.stringify(p);
    expect(json).not.toContain('Asha');
    expect(json).not.toContain('9800000000');
    expect(json).not.toContain('example.com');
    expect(json).not.toContain('tok_secret');
    expect(json).not.toContain('560001');
  });

  it('never mutates its input and passes non-objects through', () => {
    const before = JSON.stringify(order);
    toPersistedOrder(order);
    toSocketOrder(order);
    expect(JSON.stringify(order)).toBe(before);
    expect(toPersistedOrder(null)).toBeNull();
    expect(toPersistedOrder('x')).toBe('x');
    const arr = [1];
    expect(toPersistedOrder(arr)).toBe(arr);
  });

  it('the persisted projection drops guest free text and nested contact relations', () => {
    const raw = {
      ...order,
      deliveryNotes: 'call 98xxxx at the gate, flat 302',
      feedback: 'Asha says thanks',
      delivery: { customerAddress: '12 MG Road', customerPhone: '+91980', trackingToken: 't' },
      payments: [{ id: 'p1', customerInfo: { phone: '+91980' }, gatewayResponse: {} }],
      receiptDeliveries: [{ recipient: 'a@example.com' }],
      staff: { id: 's1', name: 'Ravi', email: 'ravi@example.com' },
      notes: 'no onion',
    };
    const p = toPersistedOrder(raw) as Record<string, unknown>;
    for (const f of ['deliveryNotes', 'feedback', 'delivery', 'payments', 'receiptDeliveries']) {
      expect(p).not.toHaveProperty(f);
    }
    expect(p.staff).toEqual({ id: 's1', name: 'Ravi' });
    expect(p.notes).toBe('no onion');
    expect(JSON.stringify(p)).not.toMatch(/MG Road|example\.com|9800|gate/);
    // The socket projection is unchanged by the persisted-only drops.
    expect(toSocketOrder(raw)).toHaveProperty('deliveryNotes');
  });

  it('drops the audit trail, replay fingerprints and the table row secrets', () => {
    const raw = {
      ...order,
      auditTrail: [
        { action: 'created', details: { customerName: 'Asha', deliveryAddress: '12 MG Road' } },
        { action: 'paid', details: { razorpayPaymentId: 'pay_123' } },
      ],
      qrDeviceHash: 'dev_hash',
      idempotencyKey: 'idem',
      idempotencyHash: 'idem_hash',
      table: {
        id: 't1',
        tableNumber: '4',
        displayName: 'Window 4',
        qrToken: 'qr_secret_token',
        qrCode: { url: '?t=qr_secret_token' },
        currentSession: { qrPin: '4821', qrPinDevices: ['hmac1'] },
      },
    };
    const p = toPersistedOrder(raw) as Record<string, unknown>;
    expect(p.table).toEqual({ id: 't1', tableNumber: '4', displayName: 'Window 4' });
    expect(JSON.stringify(p)).not.toMatch(
      /Asha|MG Road|pay_123|dev_hash|idem|qr_secret|4821|hmac1/,
    );
  });

  it('projects a list', () => {
    expect(toPersistedOrders([order, order]).every((o) => !('customerInfo' in o))).toBe(true);
  });
});

describe('menu cost projection', () => {
  it('drops legacy ingredients and foodCost from every item', () => {
    const menu = {
      menuVersion: 1,
      items: [
        {
          id: 'm1',
          price: 120,
          foodCost: 40,
          ingredients: [{ inventoryItemId: 'x', costPerUnit: 3 }],
        },
        { id: 'm2', price: 80 },
      ],
    };
    const out = withoutMenuCost(menu);
    expect(JSON.stringify(out)).not.toMatch(/foodCost|costPerUnit|ingredients/);
    expect(out.items[1]).toBe(menu.items[1]);
    expect(menu.items[0]).toHaveProperty('foodCost');
    expect(withoutMenuItemCost(null)).toBeNull();
    expect(withoutMenuCost({ categories: [] })).toEqual({ categories: [] });
  });
});

describe('table projection', () => {
  it('drops reservations (guest names, phones, notes) and keeps the running bill', () => {
    const t = {
      id: 't1',
      tableNumber: '4',
      currentSession: { orderId: 'o1', currentTotal: 640 },
      reservations: [{ id: 'r1', customerName: 'Asha', customerPhone: '+91980', notes: 'birthday' }],
    };
    const p = toPersistedTable(t) as Record<string, unknown>;
    expect(p).not.toHaveProperty('reservations');
    expect(p.currentSession).toEqual({ orderId: 'o1', currentTotal: 640 });
    expect(toPersistedTable(null)).toBeNull();
    expect(toPersistedTable({ id: 't2' })).toEqual({ id: 't2' });
  });

  it('never stores the QR secret, the session PIN or its device HMACs', () => {
    const t = {
      id: 't1',
      tableNumber: '4',
      displayName: 'Window 4',
      status: 'occupied',
      qrToken: 'qr_secret_token',
      qrCode: { url: 'https://x/t/4?t=qr_secret_token', dataUrl: 'data:image/png;base64,AAA' },
      maintenanceLog: [{ note: 'wobbly leg' }],
      currentSession: {
        orderId: 'o1',
        orderNumber: 'A-1',
        currentTotal: 640,
        qrPin: '4821',
        qrPinDevices: ['hmac1'],
        guestName: 'Asha',
      },
    };
    const json = JSON.stringify(toPersistedTable(t));
    expect(json).not.toMatch(/qr_secret_token|qrCode|4821|hmac1|wobbly|Asha/);
    expect(json).toContain('"currentTotal":640');
    expect(json).toContain('"displayName":"Window 4"');
  });
});

describe('table settings and floor plan projection (part C)', () => {
  const table = {
    id: 't1',
    tableNumber: '4',
    dimensions: { width: 80, height: 80 },
    rotation: 90,
    seatLayout: { top: 2 },
    settings: { isReservable: true, minPartySize: 2, notes: 'call Asha on +919800000000' },
    qrToken: 'qr_secret_token',
    currentSession: { orderId: 'o1', qrPin: '4821', qrPinDevices: ['hmac1'] },
    reservations: [{ customerName: 'Asha', customerPhone: '+919800000000' }],
  };

  it('keeps the geometry and booking rules, never the table notes', () => {
    const p = toPersistedTable(table) as Record<string, unknown>;
    expect(p.dimensions).toEqual({ width: 80, height: 80 });
    expect(p.rotation).toBe(90);
    expect(p.seatLayout).toEqual({ top: 2 });
    expect(p.settings).toEqual({ isReservable: true, minPartySize: 2 });
  });

  it('strips every table in every area and the unassigned list', () => {
    const raw = {
      areas: [
        {
          id: 'a1',
          name: 'Patio',
          backgroundImageUrl: 'https://res.cloudinary.com/c/image/upload/v1/floor-plans/x.jpg',
          layoutVersion: 4,
          fixtures: [{ id: 'f1', kind: 'bar' }],
          tables: [table],
        },
      ],
      unassignedTables: [table],
    };
    const out = toPersistedFloorAreas(raw);
    const json = JSON.stringify(out);
    expect(json).not.toMatch(/qr_secret_token|4821|hmac1|Asha|9800000000|reservations/);
    expect(out.areas[0]).toMatchObject({ id: 'a1', name: 'Patio', layoutVersion: 4 });
    expect((out.areas[0] as { fixtures: unknown[] }).fixtures).toHaveLength(1);
    expect(raw.areas[0]!.tables[0]).toHaveProperty('qrToken');
    expect(toPersistedFloorAreas(null)).toBeNull();
  });
});

describe('member:changed (BE-READ-05)', () => {
  it('parses only a business id and names the per-user room', () => {
    expect(parseMemberChanged({ businessId: 'b1', role: 'staff' })).toEqual({ businessId: 'b1' });
    expect(parseMemberChanged({})).toBeNull();
    expect(parseMemberChanged(null)).toBeNull();
    expect(memberRoom('u1')).toBe('user:u1');
  });
});

describe('menu for a role (staff money rule)', () => {
  const item = { id: 'm1', price: 500, foodCost: 90, commissionType: 'percentage', commissionValue: 10 };
  it('staff and accountants get neither cost nor commission rules', () => {
    for (const role of ['staff', 'accountant', null, undefined]) {
      const out = menuItemForRole(item, role) as Record<string, unknown>;
      expect(out).toEqual({ id: 'm1', price: 500 });
    }
  });
  it('managers and owners keep commission rules, never legacy cost', () => {
    for (const role of ['manager', 'restaurant_owner', 'franchise_owner', 'super_admin']) {
      expect(menuItemForRole(item, role)).toEqual({
        id: 'm1',
        price: 500,
        commissionType: 'percentage',
        commissionValue: 10,
      });
    }
    expect(menuForRole({ items: [item] }, 'staff')).toEqual({ items: [{ id: 'm1', price: 500 }] });
  });
});

describe('catalog:changed', () => {
  it('maps blob sections to scopes in canonical order', () => {
    expect(catalogScopesForSections(['posLayout', 'items', 'groups'])).toEqual(['items', 'layout']);
    expect(catalogScopesForSections(['modifierGroups', 'categories'])).toEqual([
      'categories',
      'modifiers',
    ]);
    expect(catalogScopesForSections(['unknown'])).toEqual([]);
  });

  it('parses only well-formed payloads', () => {
    expect(parseCatalogChanged({ businessId: 'b', revision: 3, scopes: ['items', 'nope'] })).toEqual({
      businessId: 'b',
      revision: 3,
      scopes: ['items'],
    });
    expect(parseCatalogChanged({ businessId: 'b' })).toBeNull();
    expect(parseCatalogChanged({ businessId: 'b', revision: Number.NaN })).toBeNull();
    expect(parseCatalogChanged(null)).toBeNull();
    expect(CATALOG_CHANGE_SCOPES).toHaveLength(4);
  });
});

describe('image presets', () => {
  it('has one canonical string per preset and DPR (snapshot)', () => {
    expect(allImagePresetTransformations()).toEqual([
      'c_fill,g_auto,h_64,w_64/f_auto,q_auto',
      'c_fill,g_auto,h_128,w_128/f_auto,q_auto',
      'ar_4:3,c_fill,g_auto,w_240/f_auto,q_auto',
      'ar_4:3,c_fill,g_auto,w_480/f_auto,q_auto',
      'c_fill,g_auto,h_320,w_320/f_auto,q_auto',
      'c_fill,g_auto,h_640,w_640/f_auto,q_auto',
      'c_pad,b_transparent,h_64,w_64/f_auto,q_auto',
      'c_pad,b_transparent,h_128,w_128/f_auto,q_auto',
      'c_fill,g_face,h_64,w_64/f_auto,q_auto',
      'c_fill,g_face,h_128,w_128/f_auto,q_auto',
      'c_fit,w_256/e_grayscale/f_png,q_auto',
      'c_limit,w_1600/f_auto,q_auto',
      'c_limit,w_2400/f_auto,q_auto',
      'c_fill,g_auto,h_112,w_112/f_auto,q_auto',
      'c_fill,g_auto,h_224,w_224/f_auto,q_auto',
      'ar_2:1,c_fill,g_auto,w_720/f_auto,q_auto',
      'ar_2:1,c_fill,g_auto,w_1440/f_auto,q_auto',
      'ar_4:1,c_fill,g_auto,w_1280/f_auto,q_auto',
      'ar_4:1,c_fill,g_auto,w_2560/f_auto,q_auto',
      'ar_1.91,c_fill,g_auto,w_1200/f_jpg,q_auto',
    ]);
  });

  it('caps DPR at 2 and gives print one size', () => {
    expect(imagePresetTransformation('print', 2)).toBe(imagePresetTransformation('print', 1));
    for (const p of IMAGE_PRESETS) {
      const t = imagePresetTransformation(p, 2);
      expect(t).not.toMatch(/dpr_auto|w_auto/);
      expect(IMAGE_PRESET_SPECS[p].w1).toBeGreaterThan(0);
    }
  });
});

const fullTable = {
  id: 't1',
  restaurantId: 'b1',
  tableNumber: '4',
  displayName: 'Window 4',
  capacity: 4,
  status: 'occupied',
  areaId: 'a1',
  position: { x: 10, y: 20 },
  qrToken: 'qr_secret_token',
  qrCode: {
    url: 'https://x/order/s/4?t=qr_secret_token',
    dataUrl: 'data:image/png;base64,AAA',
    generatedAt: '2026-10-01T00:00:00.000Z',
  },
  maintenanceLog: [{ action: 'cleaned' }],
  currentSession: {
    orderId: 'o1',
    orderNumber: 'A-1',
    startedAt: '2026-10-14T10:00:00.000Z',
    source: 'order',
    currentTotal: 640,
    itemCount: 3,
    qrPin: '4821',
    qrPinDevices: ['hmac1'],
  },
};

describe('order table projection', () => {
  it('reduces an included table on the socket order to the display fields', () => {
    const s = toSocketOrder({ ...order, table: fullTable }) as Record<string, unknown>;
    expect(Object.keys(s.table as object).sort()).toEqual([...ORDER_TABLE_FIELDS].sort());
    expect(JSON.stringify(s)).not.toMatch(/qr_secret_token|4821|hmac1|dataUrl/);
  });

  it('passes a null table through', () => {
    const s = toSocketOrder({ ...order, table: null }) as Record<string, unknown>;
    expect(s.table).toBeNull();
  });
});

describe('staff table projection', () => {
  it('never carries the QR token, the session PIN or its device HMACs', () => {
    const json = JSON.stringify(toStaffTable(fullTable));
    expect(json).not.toMatch(/qr_secret_token|qrToken|qrCode|4821|qrPin|hmac1/);
    const t = toStaffTable(fullTable) as Record<string, unknown>;
    expect(t.currentSession).toEqual({
      orderId: 'o1',
      orderNumber: 'A-1',
      startedAt: '2026-10-14T10:00:00.000Z',
      source: 'order',
      currentTotal: 640,
      itemCount: 3,
    });
    expect(t.position).toEqual({ x: 10, y: 20 });
    expect(t.maintenanceLog).toEqual([{ action: 'cleaned' }]);
  });

  it('with withQr keeps the link and its date, never the token column or the image', () => {
    const t = toStaffTable(fullTable, { withQr: true }) as Record<string, unknown>;
    expect(t.qrCode).toEqual({
      url: 'https://x/order/s/4?t=qr_secret_token',
      generatedAt: '2026-10-01T00:00:00.000Z',
    });
    expect(t).not.toHaveProperty('qrToken');
    expect(JSON.stringify(t)).not.toMatch(/dataUrl|4821|hmac1/);
  });

  it('reduces bookings to the floor fields: no guest phone, email or requests', () => {
    const t = toStaffTable({
      ...fullTable,
      reservations: [
        {
          id: 'r1',
          customerName: 'Asha',
          customerPhone: 'enc:phone',
          customerEmail: 'enc:email',
          specialRequests: 'nut allergy',
          createdBy: 'u1',
          partySize: 2,
          reservationTime: '19:30',
          status: 'confirmed',
          notes: 'window',
        },
      ],
    }) as { reservations: Record<string, unknown>[] };
    expect(t.reservations).toEqual([
      { id: 'r1', customerName: 'Asha', partySize: 2, reservationTime: '19:30', status: 'confirmed', notes: 'window' },
    ]);
  });

  it('QR links are for MANAGER+ only', () => {
    expect(TABLE_QR_ROLES).toEqual(['super_admin', 'franchise_owner', 'restaurant_owner', 'manager']);
    expect(canReadTableQr('manager')).toBe(true);
    expect(canReadTableQr('staff')).toBe(false);
    expect(canReadTableQr('accountant')).toBe(false);
    expect(canReadTableQr(undefined)).toBe(false);
  });

  it('passes non-objects through and never mutates its input', () => {
    expect(toStaffTable(null)).toBeNull();
    const before = JSON.stringify(fullTable);
    toStaffTable(fullTable, { withQr: true });
    expect(JSON.stringify(fullTable)).toBe(before);
  });
});
