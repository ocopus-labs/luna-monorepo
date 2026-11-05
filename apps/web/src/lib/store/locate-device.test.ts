import { describe, expect, it, vi } from 'vitest';
import { locateDevice } from './locate-device';

type Step = { lat: number; lng: number } | { code: number };

function fakeGeo(steps: Step[]) {
  const calls: PositionOptions[] = [];
  const getCurrentPosition = vi.fn(
    (ok: PositionCallback, fail?: PositionErrorCallback | null, options?: PositionOptions) => {
      calls.push(options ?? {});
      const step = steps.shift()!;
      if ('code' in step) fail?.({ code: step.code, message: '' } as GeolocationPositionError);
      else
        ok({
          coords: { latitude: step.lat, longitude: step.lng, accuracy: 30 },
        } as GeolocationPosition);
    },
  );
  return { geo: { getCurrentPosition }, calls };
}

describe('locateDevice', () => {
  it('returns the precise fix when it comes back', async () => {
    const { geo, calls } = fakeGeo([{ lat: 19.07, lng: 72.87 }]);
    expect(await locateDevice(geo, true)).toEqual({
      ok: true,
      lat: 19.07,
      lng: 72.87,
      accuracy: 30,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.enableHighAccuracy).toBe(true);
  });

  it('falls back to the network position when the precise one times out (no GPS)', async () => {
    const { geo, calls } = fakeGeo([{ code: 3 }, { lat: 18.52, lng: 73.85 }]);
    const r = await locateDevice(geo, true);
    expect(r).toMatchObject({ ok: true, lat: 18.52 });
    expect(calls[1]!.enableHighAccuracy).toBe(false);
  });

  it('falls back when the precise position is unavailable', async () => {
    const { geo } = fakeGeo([{ code: 2 }, { lat: 1, lng: 2 }]);
    expect(await locateDevice(geo, true)).toMatchObject({ ok: true });
  });

  it('does not retry a denied permission', async () => {
    const { geo, calls } = fakeGeo([{ code: 1 }]);
    expect(await locateDevice(geo, true)).toEqual({ ok: false, reason: 'denied' });
    expect(calls).toHaveLength(1);
  });

  it('keeps "unavailable" over a later timeout', async () => {
    const { geo } = fakeGeo([{ code: 2 }, { code: 3 }]);
    expect(await locateDevice(geo, true)).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('reports insecure pages and missing geolocation without asking', async () => {
    const { geo, calls } = fakeGeo([]);
    expect(await locateDevice(geo, false)).toEqual({ ok: false, reason: 'insecure' });
    expect(await locateDevice(undefined, true)).toEqual({ ok: false, reason: 'unsupported' });
    expect(calls).toHaveLength(0);
  });
});

describe('locateDevice with the app permission step', () => {
  it('asks the gate first and never touches geolocation when it refuses', async () => {
    const { setLocateGate } = await import('@ocopus/ui/maps/locate');
    const { geo } = fakeGeo([{ lat: 1, lng: 2 }]);
    setLocateGate(async () => 'denied');
    try {
      expect(await locateDevice(geo, true)).toEqual({ ok: false, reason: 'denied' });
      expect(geo.getCurrentPosition).not.toHaveBeenCalled();
      setLocateGate(async () => null);
      expect((await locateDevice(geo, true)).ok).toBe(true);
    } finally {
      setLocateGate(null);
    }
  });
});
