import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateOfflineSettingsDto } from './offline.dto';

async function errorsFor(body: Record<string, unknown>): Promise<string[]> {
  const dto = plainToInstance(UpdateOfflineSettingsDto, body);
  const errors = await validate(dto, { whitelist: true });
  return errors.map((e) => e.property);
}

describe('UpdateOfflineSettingsDto', () => {
  it('accepts values inside the bounds', async () => {
    expect(
      await errorsFor({
        enabled: true,
        windowHours: 24,
        cashPerPeriod: 1_000_000,
        upiPerTxn: 0,
        tenders: ['cash', 'upi_unverified'],
        approveMaxPct: 100,
        approveMaxPerOrder: 2_000.5,
        approvePerPeriod: 10_000,
        expectedVersion: 3,
      }),
    ).toEqual([]);
    expect(await errorsFor({})).toEqual([]);
  });

  it('refuses a window outside 24 h – 5 days or in part hours', async () => {
    for (const windowHours of [23, 121, 30.5]) {
      expect(await errorsFor({ windowHours })).toEqual(['windowHours']);
    }
  });

  it('refuses out-of-range caps and amounts with more than 2 decimals', async () => {
    expect(await errorsFor({ approveMaxPct: 100.5 })).toEqual([
      'approveMaxPct',
    ]);
    expect(await errorsFor({ approveMaxPct: -1 })).toEqual(['approveMaxPct']);
    expect(await errorsFor({ cashPerPeriod: 1_000_000.01 })).toEqual([
      'cashPerPeriod',
    ]);
    expect(await errorsFor({ upiPerTxn: 10.123 })).toEqual(['upiPerTxn']);
    expect(await errorsFor({ approvePerPeriod: '500' })).toEqual([
      'approvePerPeriod',
    ]);
  });

  it('refuses unknown or repeated tenders', async () => {
    expect(await errorsFor({ tenders: ['gateway'] })).toEqual(['tenders']);
    expect(await errorsFor({ tenders: ['cash', 'cash'] })).toEqual(['tenders']);
  });
});
