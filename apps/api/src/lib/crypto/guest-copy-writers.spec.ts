/**
 * Compliance PR-2 guard: every write of a guest contact copy goes through the
 * sealing helpers (`sealContact` / `sealText` / `sealJson`, or the
 * reservation service's `encContact`). A raw `customerInfo: { phone … }`, or
 * a `customerPhone: dto.customerPhone` inside a Prisma write to one of the
 * copy tables, fails this spec.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

const SRC = join(__dirname, '..', '..');

/** The Prisma models holding guest contact copies. */
const COPY_MODELS = [
  'order',
  'payment',
  'delivery',
  'waitlistEntry',
  'reservation',
  'receiptDelivery',
  'deviceToken',
];

/** Columns of those models that hold contact values. */
const CONTACT_COLUMNS = [
  'customerPhone',
  'customerEmail',
  'customerAddress',
  'recipient',
  'deliveryAddress',
  'billingAddress',
  'token',
];

/** Contact keys inside a `customerInfo` JSON. */
const CONTACT_KEYS = ['phone', 'email', 'address'];

/** What a sealed (or erased) value may start with. */
const SEALED_VALUE =
  /^(sealText\(|sealJson\(|sealContact\(|this\.encContact\(|encryptField\(|encryptJsonField\(|null\b|undefined\b|'REDACTED'|'\[erased\]'|Prisma\.DbNull|ERASED_CUSTOMER_INFO\b)/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === 'node_modules' || name === 'generated') continue;
      walk(p, out);
    } else if (
      name.endsWith('.ts') &&
      !name.endsWith('.spec.ts') &&
      !name.endsWith('.d.ts')
    ) {
      out.push(p);
    }
  }
  return out;
}

/** The text between the bracket at `open` and its match (exclusive). */
function balanced(src: string, open: number): string {
  const pair: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
  const stack: string[] = [];
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      for (i++; i < src.length && src[i] !== q; i++) {
        if (src[i] === '\\') i++;
      }
      continue;
    }
    if (pair[c]) stack.push(pair[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return src.slice(open + 1, i);
    }
  }
  return src.slice(open + 1);
}

/**
 * Comments blanked (same length, so line numbers hold): an apostrophe in a
 * comment would otherwise read as a string quote.
 */
function stripComments(src: string): string {
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      const start = i;
      for (i++; i < src.length && src[i] !== c; i++) {
        if (src[i] === '\\') i++;
      }
      out += src.slice(start, i + 1);
    } else if (c === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i);
      const stop = end < 0 ? src.length : end;
      out += ' '.repeat(stop - i);
      i = stop - 1;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop - 1;
    } else {
      out += c;
    }
  }
  return out;
}

/** `where: { … }` blocks removed (filters, not writes). */
function stripWhere(text: string): string {
  let out = text;
  for (;;) {
    const m = /\bwhere:\s*\{/.exec(out);
    if (!m) return out;
    const open = m.index + m[0].length - 1;
    const body = balanced(out, open);
    out = out.slice(0, m.index) + out.slice(open + body.length + 2);
  }
}

/** The value expression after `key:` at `at`, up to the next top-level `,`. */
function valueAt(text: string, at: number): string {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if ('({['.includes(c)) depth++;
    else if (')}]'.includes(c)) {
      if (depth === 0) return text.slice(at, i).trim();
      depth--;
    } else if (c === ',' && depth === 0) return text.slice(at, i).trim();
  }
  return text.slice(at).trim();
}

export interface Violation {
  file: string;
  line: number;
  text: string;
}

/** Raw guest-contact writes in one source file. */
export function findRawContactWrites(file: string, raw: string): Violation[] {
  const src = stripComments(raw);
  const out: Violation[] = [];
  const lineOf = (i: number) => src.slice(0, i).split('\n').length;
  const push = (i: number, text: string) =>
    out.push({ file, line: lineOf(i), text: text.slice(0, 120) });

  // 1. A `customerInfo: { … }` literal carrying a contact key, anywhere.
  const infoRe = /\bcustomerInfo:\s*\{/g;
  for (let m = infoRe.exec(src); m; m = infoRe.exec(src)) {
    const body = balanced(src, m.index + m[0].length - 1);
    // Only the literal's own keys (nested objects are other things).
    const top = body.replace(/\{[^{}]*\}/g, '{}');
    if (
      CONTACT_KEYS.some((k) =>
        new RegExp(`(^|[\\s,{])${k}\\s*[:,}]|(^|[\\s,{])${k}\\s*$`).test(top),
      )
    ) {
      push(m.index, m[0] + body);
    }
  }

  // 2. Inside a Prisma write to a copy model, every contact column is sealed.
  const writeRe = new RegExp(
    `\\.(${COPY_MODELS.join('|')})\\.(create|createMany|update|updateMany|upsert)\\(`,
    'g',
  );
  for (let m = writeRe.exec(src); m; m = writeRe.exec(src)) {
    const args = stripWhere(balanced(src, m.index + m[0].length - 1));
    const model = m[1];
    const cols = CONTACT_COLUMNS.filter(
      (col) => col !== 'token' || model === 'deviceToken',
    );
    const colRe = new RegExp(`\\b(${cols.join('|')}|customerInfo):\\s*`, 'g');
    for (let c = colRe.exec(args); c; c = colRe.exec(args)) {
      const value = valueAt(args, c.index + c[0].length);
      if (c[1] === 'customerInfo' && value.startsWith('{')) continue; // rule 1
      if (c[1] === 'customerInfo' && value === 'true') continue; // a select
      if (value === 'true' || value === 'false') continue; // select/include
      if (!SEALED_VALUE.test(value)) push(m.index, `${c[1]}: ${value}`);
    }
  }

  // 3. A contact column assigned on a hand-built update object.
  const assignRe = new RegExp(
    `\\b\\w+\\.(${CONTACT_COLUMNS.filter((c) => c !== 'token' && c !== 'recipient').join('|')})\\s*=\\s*`,
    'g',
  );
  for (let m = assignRe.exec(src); m; m = assignRe.exec(src)) {
    if (src[m.index + m[0].length] === '=') continue; // a comparison
    const value = valueAt(src.replace(/;/g, ','), m.index + m[0].length);
    if (!SEALED_VALUE.test(value)) push(m.index, `${m[1]} = ${value}`);
  }
  return out;
}

describe('guest contact copies are sealed on every write (compliance PR-2)', () => {
  it('finds no raw contact write in src/', () => {
    const skip = (rel: string) =>
      rel.startsWith('lib/crypto/') || // the helpers themselves
      /\/dto\//.test(rel) || // request shapes, not writes
      rel.startsWith('generated/');
    const violations: Violation[] = [];
    for (const file of walk(SRC)) {
      const rel = relative(SRC, file).replace(/\\/g, '/');
      if (skip(rel)) continue;
      violations.push(...findRawContactWrites(rel, readFileSync(file, 'utf8')));
    }
    expect(violations).toEqual([]);
  });

  describe('the checker itself', () => {
    it('flags a raw customerInfo literal with a phone', () => {
      const v = findRawContactWrites(
        'x.ts',
        `await tx.order.create({ data: { customerInfo: { name, phone: dto.phone } } });`,
      );
      expect(v.length).toBeGreaterThan(0);
    });

    it('flags shorthand contact keys', () => {
      const v = findRawContactWrites(
        'x.ts',
        `const o = { customerInfo: { name, email } };`,
      );
      expect(v).toHaveLength(1);
    });

    it('flags a raw phone column on a copy model', () => {
      const v = findRawContactWrites(
        'x.ts',
        `this.prisma.waitlistEntry.create({ data: { customerPhone: dto.customerPhone, partySize: 2 } })`,
      );
      expect(v).toHaveLength(1);
    });

    it('flags a raw assignment on an update object', () => {
      const v = findRawContactWrites(
        'x.ts',
        `updateData.customerPhone = dto.customerPhone;`,
      );
      expect(v).toHaveLength(1);
    });

    it('accepts sealed writes, erasure values, selects and filters', () => {
      const v = findRawContactWrites(
        'x.ts',
        [
          `tx.order.create({ data: { customerInfo: sealContact(dto.customerInfo) as object } })`,
          `tx.payment.create({ data: { customerInfo: { source: 'online', trackingToken } } })`,
          `tx.delivery.updateMany({ where: { customerPhone: x }, data: { customerPhone: 'REDACTED', customerAddress: sealText(a) ?? '' } })`,
          `tx.order.findMany({ select: { customerInfo: true, deliveryAddress: true } })`,
          `tx.reservation.updateMany({ data: { customerPhone: null, customerEmail: null } })`,
          `updateData.customerPhone = this.encContact(dto.customerPhone);`,
          `if (row.customerPhone === phone) {}`,
        ].join('\n'),
      );
      expect(v).toEqual([]);
    });
  });
});
