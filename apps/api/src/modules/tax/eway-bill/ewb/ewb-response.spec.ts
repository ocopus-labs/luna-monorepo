import ExcelJS from 'exceljs';
import { xlsxWithinLimits } from '../../utils/xlsx-guard';
import {
  EwbResponseUnreadable,
  parseEwbDateTime,
  parseEwbResponse,
} from './ewb-response';

/**
 * RX-25: reading what the e-way bill portal hands back. NIC's response
 * shapes (docs.ewaybillgst.gov.in, API v1.03: generate, update vehicle,
 * cancel) and the bulk result sheet as CSV/XLSX.
 */

const buf = (s: string) => Buffer.from(s, 'utf8');

describe('parseEwbDateTime', () => {
  it("reads NIC's formats as India time, including `12.00:00 PM`", () => {
    expect(parseEwbDateTime('25/09/2018  10:30:00 AM')?.toISOString()).toBe(
      '2018-09-25T05:00:00.000Z',
    );
    expect(parseEwbDateTime('26/09/2018  12.00:00 PM')?.toISOString()).toBe(
      '2018-09-26T06:30:00.000Z',
    );
    expect(parseEwbDateTime('2020-04-26 23:59:00')?.toISOString()).toBe(
      '2020-04-26T18:29:00.000Z',
    );
    expect(parseEwbDateTime('')).toBeNull();
  });
});

describe('parseEwbResponse', () => {
  it("NIC's generate response (with the document added) as JSON", async () => {
    const rows = await parseEwbResponse(
      buf(
        JSON.stringify({
          docNo: 'INV2627/000123',
          docDate: '25/10/2026',
          ewayBillNo: 271008683051,
          ewayBillDate: '25/10/2026  10:30:00 AM',
          validUpto: '26/10/2026  11:59:00 PM',
          alert: '',
        }),
      ),
      'result.json',
    );
    expect(rows).toEqual([
      expect.objectContaining({
        row: 1,
        ewbNo: '271008683051',
        docNumber: 'INV2627/000123',
        docDate: '2026-10-25',
        ewbDate: new Date('2026-10-25T05:00:00Z'),
        validUntil: new Date('2026-10-26T18:29:00Z'),
        error: null,
      }),
    ]);
  });

  it('arrays and wrappers, the IRP names, errors and cancellations', async () => {
    const rows = await parseEwbResponse(
      buf(
        JSON.stringify({
          status: '1',
          data: [
            {
              DocNo: 'INV/1',
              EwbNo: 281008688443,
              EwbDt: '2026-10-25 15:18:00',
              EwbValidTill: '2026-10-26 23:59:00',
            },
            { docNo: 'INV/2', error: { errorCodes: '240,312' } },
            {
              ewbNo: '281008688444',
              status: 'CNL',
              cancelDate: '25/10/2026 18:00:00',
            },
          ],
        }),
      ),
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      ewbNo: '281008688443',
      docNumber: 'INV/1',
    });
    expect(rows[1]).toMatchObject({
      ewbNo: null,
      docNumber: 'INV/2',
      error: 'Error 240,312',
    });
    expect(rows[2]).toMatchObject({ ewbNo: '281008688444', status: 'CNL' });
    expect(rows[2].cancelDate?.toISOString()).toBe('2026-10-25T12:30:00.000Z');
  });

  it('a vehicle update (Part-B) response', async () => {
    const [row] = await parseEwbResponse(
      buf(
        JSON.stringify([
          {
            ewbNo: 271008683051,
            vehUpdDate: '27/10/2026 10:56:00 AM',
            validUpto: '29/10/2026 11:59:00 PM',
          },
        ]),
      ),
    );
    expect(row.ewbNo).toBe('271008683051');
    expect(row.vehicleUpdatedAt?.toISOString()).toBe(
      '2026-10-27T05:26:00.000Z',
    );
    expect(row.validUntil?.toISOString()).toBe('2026-10-29T18:29:00.000Z');
  });

  it('the result sheet as CSV, headers matched by name', async () => {
    const csv = [
      'Bulk generation result',
      'Sl No,Doc No,Doc Date,E-Way Bill No.,EWB Date,Valid Upto,Errors',
      '1,INV2627/000123,25/10/2026,2710 0868 3051,25/10/2026 10:30:00 AM,26/10/2026 11:59:00 PM,',
      '2,INV2627/000124,25/10/2026,,,,"312: Invalid pincode of 27AABCK1234M1ZX"',
    ].join('\r\n');
    const rows = await parseEwbResponse(buf(csv), 'result.csv');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      ewbNo: '271008683051',
      docNumber: 'INV2627/000123',
      docDate: '2026-10-25',
    });
    expect(rows[1]).toMatchObject({
      ewbNo: null,
      error: '312: Invalid pincode of 27AABCK1234M1ZX',
    });
  });

  it('the result sheet as XLSX', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Result');
    ws.addRow(['EWB No', 'Document No', 'Document Type', 'Valid Until']);
    ws.addRow([
      '271008683051',
      'INV/9',
      'Tax Invoice',
      '27/10/2026 11:59:00 PM',
    ]);
    const file = Buffer.from(await wb.xlsx.writeBuffer());
    const [row] = await parseEwbResponse(file, 'r.xlsx');
    expect(row).toMatchObject({
      ewbNo: '271008683051',
      docNumber: 'INV/9',
      docType: 'INV',
    });
    expect(row.validUntil?.toISOString()).toBe('2026-10-27T18:29:00.000Z');
  });

  it('a key or header named like an Object member is no field', async () => {
    const [row] = await parseEwbResponse(
      buf(
        '{"docNo":"INV/1","ewayBillNo":271008683051,"constructor":"X","toString":"Y","__proto__":{"docNo":"Z"}}',
      ),
    );
    expect(row.docNumber).toBe('INV/1');
    const csv = await parseEwbResponse(
      buf('EWB No,constructor,Doc No\n271008683051,hacked,INV/2\n'),
      'r.csv',
    );
    expect(csv[0].docNumber).toBe('INV/2');
  });

  it('refuses an XLSX whose parts inflate past the cap, before opening it', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('R').addRow(['EWB No', 'Doc No']);
    const file = Buffer.from(await wb.xlsx.writeBuffer());
    expect(xlsxWithinLimits(file)).toBe(true);
    expect(xlsxWithinLimits(file, 100)).toBe(false);
    expect(xlsxWithinLimits(Buffer.from('PK not a zip'))).toBe(false);
  });

  it('refuses what it cannot read', async () => {
    await expect(parseEwbResponse(buf('not json'), 'x.json')).rejects.toThrow(
      EwbResponseUnreadable,
    );
    await expect(parseEwbResponse(buf('a,b\n1,2'), 'x.csv')).rejects.toThrow(
      EwbResponseUnreadable,
    );
    await expect(parseEwbResponse(buf('[]'))).rejects.toThrow(
      EwbResponseUnreadable,
    );
  });
});
