// class-validator decorators need the metadata polyfill. Nest loads it in
// main.ts; jest has no setupFiles.
import 'reflect-metadata';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { IsTimeZone } from './is-time-zone.decorator';

class Outlet {
  @IsTimeZone()
  timezone: string;
}

/**
 * `Restaurant.timezone` accepted any string until this decorator existed, so a
 * typo was stored happily and then threw inside `Intl.DateTimeFormat` on the
 * next read. With appointments the zone becomes the thing every slot and shift
 * window resolves against, which turns that into a booking flow that 500s.
 */
describe('IsTimeZone', () => {
  async function errorsFor(timezone: unknown) {
    const dto = plainToInstance(Outlet, { timezone });
    return (await validate(dto)).map((e) => e.property);
  }

  it.each(['Asia/Kolkata', 'America/New_York', 'UTC', 'Pacific/Chatham'])(
    'accepts %s',
    async (tz) => {
      expect(await errorsFor(tz)).toEqual([]);
    },
  );

  it.each(['Asia/Kolkatta', 'Mars/Olympus', 'GMT+5:30', '', 'null'])(
    'rejects %p at write time rather than at read time',
    async (tz) => {
      expect(await errorsFor(tz)).toContain('timezone');
    },
  );

  it.each([null, undefined, 42, {}])('rejects the non-string %p', async (v) => {
    expect(await errorsFor(v)).toContain('timezone');
  });

  it('explains what a valid value looks like', async () => {
    const dto = plainToInstance(Outlet, { timezone: 'Asia/Kolkatta' });
    const [error] = await validate(dto);
    expect(Object.values(error.constraints ?? {}).join(' ')).toMatch(
      /IANA timezone/,
    );
  });
});
