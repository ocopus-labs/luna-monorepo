import ExcelJS from 'exceljs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  IrpResponseUnreadable,
  decodeIrpJwt,
  parseCsv,
  parseIrpDateTime,
  parseIrpResponse,
} from './irp-response';

/**
 * RX-24: reading the IRP's response back. The fixture is NIC's own sample
 * IRN response (sandbox "Generate IRN" page), with a real signed invoice and
 * signed QR JWT.
 */
const sample = JSON.parse(
  readFileSync(
    join(__dirname, 'schema', 'nic-sample-irn-response.json'),
    'utf8',
  ),
) as Record<string, unknown>;
const IRN = sample.Irn as string;
const buf = (s: string) => Buffer.from(s, 'utf8');

function jwt(data: object): string {
  const b64 = (o: object) =>
    Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'RS256' })}.${b64({ data: JSON.stringify(data), iss: 'NIC' })}.c2ln`;
}

describe('parseIrpResponse', () => {
  it('reads NIC’s IRN response: IRN, ack (India time) and the document from the signed QR', async () => {
    const [row] = await parseIrpResponse(
      buf(JSON.stringify(sample)),
      'resp.json',
    );
    expect(row).toMatchObject({
      row: 1,
      irn: IRN,
      ackNo: '112010000002315',
      docNumber: 'DD-20200804-9',
      docType: 'INV',
      docDate: '2020-08-04',
      sellerGstin: '37ARZPT4384Q1MT',
      status: 'ACT',
      value: 7776.3,
      error: null,
    });
    expect(row.ackDate?.toISOString()).toBe('2020-08-05T09:48:00.000Z');
    expect(row.signedQrCode).toBe(sample.SignedQRCode);
    expect(row.signedInvoice).toBe(sample.SignedInvoice);
  });

  it('reads arrays, wrappers and the API’s Data-as-string', async () => {
    const one = { ...sample };
    expect(
      await parseIrpResponse(buf(JSON.stringify([one, one]))),
    ).toHaveLength(2);
    expect(
      await parseIrpResponse(buf(JSON.stringify({ results: [one] }))),
    ).toHaveLength(1);
    const wrapped = {
      Status: 1,
      Data: JSON.stringify(one),
      ErrorDetails: null,
    };
    const [row] = await parseIrpResponse(buf(JSON.stringify(wrapped)));
    expect(row.irn).toBe(IRN);
  });

  it('keeps a refused document’s error and a cancellation', async () => {
    const rows = await parseIrpResponse(
      buf(
        JSON.stringify([
          {
            DocDtls: { Typ: 'INV', No: 'INV2627/000009', Dt: '25/10/2026' },
            ErrorDetails: [
              { ErrorCode: '2150', ErrorMessage: 'Duplicate IRN' },
            ],
          },
          { Irn: IRN, CancelDate: '2026-10-25 18:00:00' },
        ]),
      ),
    );
    expect(rows[0]).toMatchObject({
      irn: null,
      docNumber: 'INV2627/000009',
      docType: 'INV',
      docDate: '2026-10-25',
      error: '2150: Duplicate IRN',
    });
    expect(rows[1].irn).toBe(IRN);
    expect(rows[1].cancelDate?.toISOString()).toBe('2026-10-25T12:30:00.000Z');
  });

  it('a duplicate-IRN refusal (2150) carries the existing IRN under InfoDtls: read as the IRN', async () => {
    const [row] = await parseIrpResponse(
      buf(
        JSON.stringify({
          DocDtls: { Typ: 'INV', No: 'INV2627/000010', Dt: '25/10/2026' },
          ErrorDetails: [{ ErrorCode: '2150', ErrorMessage: 'Duplicate IRN' }],
          InfoDtls: [
            {
              InfoCode: 'DUPIRN',
              Desc: {
                AckNo: 112610000000010,
                AckDt: '2026-10-25 11:00:00',
                Irn: 'E'.repeat(64),
              },
            },
          ],
        }),
      ),
    );
    expect(row).toMatchObject({
      irn: 'e'.repeat(64),
      ackNo: '112610000000010',
      docNumber: 'INV2627/000010',
      error: null,
    });
    expect(row.ackDate?.toISOString()).toBe('2026-10-25T05:30:00.000Z');
  });

  it('reads a CSV result sheet by header name, in any order, quoted', async () => {
    const qr = jwt({
      SellerGstin: '27AAPFU0939F1ZV',
      DocNo: 'INV2627/000123',
      DocTyp: 'INV',
      DocDt: '25/10/2026',
      TotInvVal: 3184.4,
      Irn: 'b'.repeat(64),
    });
    const csv = [
      'Report generated on 25/10/2026',
      'Sl. No.,Document No.,Document Type,Document Date,Acknowledgement No.,Acknowledgement Date,IRN,Signed QR Code,Status,Error Message',
      `1,INV2627/000123,Invoice,25/10/2026,112610000000001,25/10/2026 03:18:00 PM,${'B'.repeat(64)},"${qr}",ACT,`,
      '2,"INV2627/000124",INV,25-10-2026,,,,,,"3028: GSTIN of buyer is invalid, check"',
    ].join('\r\n');
    const rows = await parseIrpResponse(buf(csv), 'result.csv');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      docNumber: 'INV2627/000123',
      docType: 'INV',
      docDate: '2026-10-25',
      ackNo: '112610000000001',
      irn: 'b'.repeat(64),
      sellerGstin: '27AAPFU0939F1ZV',
      value: 3184.4,
    });
    expect(rows[0].ackDate?.toISOString()).toBe('2026-10-25T09:48:00.000Z');
    expect(rows[1]).toMatchObject({
      docNumber: 'INV2627/000124',
      irn: null,
      error: '3028: GSTIN of buyer is invalid, check',
    });
  });

  it('reads an XLSX result sheet', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Result');
    ws.addRow([
      'Doc No',
      'Doc Type',
      'Doc Date',
      'Ack No',
      'Ack Date',
      'IRN',
      'Status',
    ]);
    ws.addRow([
      'INV2627/000123',
      'INV',
      '25/10/2026',
      '112610000000001',
      new Date(Date.UTC(2026, 9, 25, 15, 18)),
      'c'.repeat(64),
      'ACT',
    ]);
    const file = Buffer.from(await wb.xlsx.writeBuffer());
    const [row] = await parseIrpResponse(file, 'result.xlsx');
    expect(row).toMatchObject({
      docNumber: 'INV2627/000123',
      docType: 'INV',
      ackNo: '112610000000001',
      irn: 'c'.repeat(64),
      status: 'ACT',
    });
    expect(row.ackDate?.toISOString()).toBe('2026-10-25T09:48:00.000Z');
  });

  it('refuses a file with no IRN column or rows', async () => {
    await expect(
      parseIrpResponse(buf('a,b\n1,2'), 'x.csv'),
    ).rejects.toBeInstanceOf(IrpResponseUnreadable);
    await expect(parseIrpResponse(buf('{"hello":1}'))).rejects.toBeInstanceOf(
      IrpResponseUnreadable,
    );
    await expect(
      parseIrpResponse(buf('not json {'), 'x.json'),
    ).rejects.toBeInstanceOf(IrpResponseUnreadable);
    await expect(
      parseIrpResponse(Buffer.from([0x50, 0x4b, 1, 2]), 'x.xlsx'),
    ).rejects.toBeInstanceOf(IrpResponseUnreadable);
  });
});

describe('helpers', () => {
  it('decodes an IRP JWT payload, and nothing else', () => {
    expect(decodeIrpJwt(sample.SignedQRCode as string)).toMatchObject({
      DocNo: 'DD-20200804-9',
      Irn: IRN,
    });
    expect(decodeIrpJwt('not.a.jwt')).toBeNull();
    expect(decodeIrpJwt(null)).toBeNull();
  });

  it('parses IRP date-times as India time', () => {
    expect(parseIrpDateTime('2026-10-25 00:10:00')?.toISOString()).toBe(
      '2026-10-24T18:40:00.000Z',
    );
    expect(parseIrpDateTime('25/10/2026 12:00:00 AM')?.toISOString()).toBe(
      '2026-10-24T18:30:00.000Z',
    );
    expect(parseIrpDateTime('garbage')).toBeNull();
  });

  it('parses CSV quoting', () => {
    expect(parseCsv('a,"b ""q"", c"\n1,2')).toEqual([
      ['a', 'b "q", c'],
      ['1', '2'],
    ]);
  });
});
