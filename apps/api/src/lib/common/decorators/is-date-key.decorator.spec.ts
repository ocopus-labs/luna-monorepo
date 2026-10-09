import { validate } from 'class-validator';
import { IsDateKey, isDateKey } from './is-date-key.decorator';

class Probe {
  @IsDateKey()
  day: string;
}

describe('IsDateKey (D9)', () => {
  it.each(['2026-10-05', '2028-02-29', '2026-12-31'])(
    'accepts %s',
    async (day) => {
      const p = Object.assign(new Probe(), { day });
      expect(await validate(p)).toHaveLength(0);
    },
  );

  it.each([
    '2026-02-31',
    '2026-13-01',
    '2027-02-29',
    '2026-10-5',
    '2026-10-05T00:00:00Z',
  ])('rejects %s', async (day) => {
    const p = Object.assign(new Probe(), { day });
    expect(await validate(p)).toHaveLength(1);
    expect(isDateKey(day)).toBe(false);
  });
});
