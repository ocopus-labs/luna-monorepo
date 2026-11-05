import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AddressDto } from './dto/create-business.dto';
import { UpdateBusinessDto } from './dto';
import { newBusinessData } from './business-create';
import { updateColumns } from './business-update-steps';
import { locationColumns } from './business-records';

/** MAP-3: the address carries how the pin was set; never a Mapbox place id. */
describe('AddressDto: MAP-3 source and accuracy', () => {
  const base = { country: 'IN', lat: 18.5591, lng: 73.7864 };
  const errorsOf = async (body: Record<string, unknown>) =>
    (
      await validate(plainToInstance(AddressDto, { ...base, ...body }), {
        whitelist: true,
        forbidNonWhitelisted: true,
      })
    ).map((e) => e.property);

  it.each(['search', 'gps', 'pin', 'typed', 'geocoded'])(
    'accepts source %s',
    async (source) => {
      expect(await errorsOf({ source })).toEqual([]);
    },
  );

  it('refuses an unknown source', async () => {
    expect(await errorsOf({ source: 'mapbox' })).toEqual(['source']);
  });

  it('refuses an accuracy out of range', async () => {
    expect(await errorsOf({ source: 'gps', accuracyM: 25 })).toEqual([]);
    expect(await errorsOf({ source: 'gps', accuracyM: -1 })).toEqual([
      'accuracyM',
    ]);
    expect(await errorsOf({ source: 'gps', accuracyM: 100_001 })).toEqual([
      'accuracyM',
    ]);
  });

  it('a place id is not part of the address', async () => {
    expect(await errorsOf({ placeId: 'dXJuOm1ieHBvaTo' })).toEqual(['placeId']);
  });
});

describe('locationColumns', () => {
  it('describes the pin the same write stores', () => {
    expect(
      locationColumns({ lat: 1, lng: 2, source: 'gps', accuracyM: 8.6 }),
    ).toEqual({ locationSource: 'gps', locationAccuracyM: 9 });
    expect(locationColumns({ lat: 1, lng: 2, source: 'pin' })).toEqual({
      locationSource: 'pin',
      locationAccuracyM: null,
    });
    expect(locationColumns({ source: 'search' })).toEqual({
      locationSource: null,
      locationAccuracyM: null,
    });
    expect(locationColumns({ lat: 0, lng: 0, source: 'pin' })).toEqual({
      locationSource: 'pin',
      locationAccuracyM: null,
    });
  });
});

describe('MAP-3 writes: the columns ride with the address', () => {
  const at = { lat: 18.55912, lng: 73.78644 };
  const address = { street: 'x', country: 'IN', postalCode: '411045' };

  it.each([
    [{ ...at, source: 'gps', accuracyM: 12.4 }, 'gps', 12],
    [{ ...at, source: 'search', accuracyM: 12 }, 'search', null],
    [{ ...at, source: 'geocoded' }, 'geocoded', null],
    [{ ...at }, null, null],
    [{ source: 'gps', accuracyM: 9 }, null, null],
  ] as [Record<string, unknown>, string | null, number | null][])(
    'update stores %p as %p / %p',
    (location, source, accuracy) => {
      const dto: UpdateBusinessDto = { address: { ...address, ...location } };
      const data = updateColumns(dto, undefined);
      expect(data).toMatchObject({
        locationSource: source,
        locationAccuracyM: accuracy,
      });
      // The address JSON keeps only the pin, never the source or a place id.
      expect(data.address).not.toHaveProperty('source');
      expect(data.address).not.toHaveProperty('accuracyM');
    },
  );

  it('an update without an address leaves the columns alone', () => {
    const data = updateColumns({ name: 'New' }, undefined);
    expect(data).not.toHaveProperty('locationSource');
  });

  it('create stores how the pin was set', () => {
    const data = newBusinessData({
      dto: {
        name: 'Hotel Sai',
        type: 'restaurant',
        address: { ...address, ...at, source: 'gps', accuracyM: 30 },
        contact: {},
        settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
      },
      ownerId: 'owner-1',
      slug: 'hotel-sai',
      businessKind: 'store',
      logoUrl: undefined,
      franchiseContext: undefined,
    });
    expect(data).toMatchObject({
      locationSource: 'gps',
      locationAccuracyM: 30,
      address: { coordinates: at },
    });
  });
});
