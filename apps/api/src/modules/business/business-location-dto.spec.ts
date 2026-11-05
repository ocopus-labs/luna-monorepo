import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AddressDto } from './dto/create-business.dto';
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
